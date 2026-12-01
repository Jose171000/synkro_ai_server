import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, Repository } from 'typeorm';
import { StrategyTask } from '../estrategia/entities/strategy-task.entity';
import { Store } from '../stores/entities/store.entity';
import { StoreAssignment } from '../stores/entities/store-assignment.entity';
import { StoreMember } from '../stores/entities/store-member.entity';
import { MailService } from '../mail/mail.service';
import { permisosEfectivos } from '../stores/permissions';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../users/user-role';
import { Meeting, MOTIVOS_GESTIONADA, MOTIVOS_SOLO_SYNC } from './entities/meeting.entity';
import { GoogleService } from './google.service';
import { ladoDe, Persona, personaNombrada, quienesHablan, quienEsQuien } from './participantes';
import { sinRepetidos } from './pendientes';
import { PendienteDeReunion, ResumenIa } from './resumen-ia';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CADA = 5 * 60 * 1000;
const ESPERA_ENTRE_INTENTOS = 10 * 60 * 1000;
/** Pasado esto sin texto, se da por hecho que no hubo transcripción. */
const PLAZO = 24 * 3600 * 1000;
const MAXIMO_DE_FALLOS_DE_IA = 5;

const motivoDe = (m: string) => (MOTIVOS_GESTIONADA as Record<string, string>)[m] ?? (MOTIVOS_SOLO_SYNC as Record<string, string>)[m] ?? m;

export type EstadoDeTranscripcion = 'pendiente' | 'procesando' | 'lista' | 'sin_transcripcion' | 'sin_resumen';

/**
 * Después de cada reunión: trae la transcripción de Google, la resume con IA y, en tiendas gestionadas, crea los pendientes
 * (docs/modulo-gestion-estrategia.md, sección 7.2). Cada reunión se toma de forma atómica para no procesarla dos veces.
 */
@Injectable()
export class TranscripcionesService implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(TranscripcionesService.name);
    private temporizador: NodeJS.Timeout | null = null;

    constructor(
        @InjectRepository(Meeting) private readonly reuniones: Repository<Meeting>,
        @InjectRepository(StrategyTask) private readonly tareas: Repository<StrategyTask>,
        @InjectRepository(Store) private readonly stores: Repository<Store>,
        @InjectRepository(StoreAssignment) private readonly asignaciones: Repository<StoreAssignment>,
        @InjectRepository(User) private readonly users: Repository<User>,
        private readonly google: GoogleService,
        private readonly ia: ResumenIa,
        @InjectRepository(StoreMember) private readonly miembros: Repository<StoreMember>,
        @Optional() private readonly mail?: MailService,
    ) { }

    onModuleInit() {
        if (process.env.JEST_WORKER_ID) return;
        this.temporizador = setInterval(() => void this.revisar().catch((e) => this.logger.error(e?.message)), CADA);
        this.temporizador.unref?.();
    }

    onModuleDestroy() {
        if (this.temporizador) clearInterval(this.temporizador);
    }

    /** Las reuniones ya terminadas que todavía esperan su transcripción. */
    async revisar(ahora = new Date()): Promise<void> {
        if (!(await this.google.disponible())) return;
        const filas = await this.reuniones.find({ where: { status: 'agendada', transcriptStatus: 'pendiente', endAt: LessThan(new Date(ahora.getTime() - CADA)) }, take: 20 });
        for (const m of filas) {
            if (!m.meetCode || (m.lastAttemptAt && ahora.getTime() - m.lastAttemptAt.getTime() < ESPERA_ENTRE_INTENTOS)) continue;
            await this.procesar(m.id, ahora).catch((e) => this.logger.error(`No se pudo procesar la reunión ${m.id}: ${e?.message}`));
        }
    }

    /** Intenta completar una reunión. Devuelve en qué quedó. */
    async procesar(id: string, ahora = new Date()): Promise<EstadoDeTranscripcion> {
        const tomada = await this.reuniones.update({ id, status: 'agendada', transcriptStatus: In(['pendiente', 'sin_transcripcion', 'sin_resumen']) }, { transcriptStatus: 'procesando', lastAttemptAt: ahora });
        const m = await this.reuniones.findOne({ where: { id }, relations: { store: true, createdBy: true } });
        if (!m) throw new NotFoundException('Reunión no encontrada.');
        if (!tomada.affected) return m.transcriptStatus;

        try {
            let transcripcion = m.transcript;
            if (!transcripcion) {
                const traida = m.meetCode ? await this.google.transcripcion(m.meetCode, m.createdAt) : { enCurso: false, texto: '' };
                if (traida.enCurso || !traida.texto) {
                    const vencida = !traida.enCurso && ahora.getTime() - m.endAt.getTime() > PLAZO;
                    return this.dejar(id, vencida ? 'sin_transcripcion' : 'pendiente');
                }
                transcripcion = traida.texto;
                // El texto se guarda antes de resumir: Google borra las líneas a los 30 días y la IA puede fallar.
                await this.reuniones.update({ id }, { transcript: transcripcion });
            }
            let resumen;
            try {
                const { equipo, cliente } = await this.personas(m.store.id);
                const existentes = m.store.managed ? await this.titulosExistentes(m.store.id) : [];
                resumen = await this.ia.resumir(transcripcion, { tienda: m.store.name, userId: m.createdBy?.id ?? null, participantes: quienEsQuien(transcripcion, equipo, cliente), existentes: existentes.slice(0, 60) });
            } catch (e: any) {
                this.logger.error(`La IA no pudo resumir la reunión ${id}: ${e?.message}`);
                const fallos = m.attempts + 1;
                await this.reuniones.update({ id }, { attempts: fallos });
                return this.dejar(id, fallos >= MAXIMO_DE_FALLOS_DE_IA ? 'sin_resumen' : 'pendiente');
            }
            if (m.store.managed) await this.crearPendientes(m, resumen.pendientes);
            await this.reuniones.update({ id }, { summary: resumen.resumen, keyPoints: resumen.puntos, transcriptStatus: 'lista' });
            void this.avisarResumen(m, resumen.puntos);
            return 'lista';
        } catch (e) {
            await this.dejar(id, 'pendiente');
            throw e;
        }
    }

    /** Al quedar listo el resumen, le llega un correo a la gente del cliente que puede ver la estrategia (el equipo de Synkro ya lo sabe). */
    private async avisarResumen(m: Meeting, puntos: string[]): Promise<void> {
        try {
            if (!this.mail) return;
            const [{ equipo }, miembros] = await Promise.all([this.personas(m.store.id), this.miembros.find({ where: { store: { id: m.store.id } }, relations: { user: true, customRole: true } })]);
            const deSynkro = new Set(equipo.map((p) => p.id));
            const fecha = new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', day: 'numeric', month: 'long' }).format(m.startAt);
            for (const x of miembros) {
                if (deSynkro.has(x.user.id) || x.user.isActive === false || !x.user.email || !permisosEfectivos(x.role, x.customRole).includes('estrategia.ver')) continue;
                await this.mail.sendAvisoDeEstrategia(x.user.email, {
                    storeName: m.store.name,
                    subject: `Ya está el resumen de tu reunión del ${fecha}`,
                    heading: 'Resumen de la reunión',
                    intro: `Ya puedes ver el resumen, los acuerdos y la transcripción de la reunión del ${fecha} en Synkro.`,
                    title: motivoDe(m.reason),
                    lines: puntos.slice(0, 5),
                    comment: null,
                }).catch((e) => this.logger.error(`No se pudo avisar a ${x.user.email} del resumen: ${e?.message}`));
            }
        } catch (e: any) {
            this.logger.error(`No se pudo avisar del resumen de la reunión ${m.id}: ${e?.message}`);
        }
    }

    private async dejar(id: string, estado: EstadoDeTranscripcion): Promise<EstadoDeTranscripcion> {
        await this.reuniones.update({ id }, { transcriptStatus: estado });
        return estado;
    }

    /** El equipo de Synkro de la tienda (responsables y superadmins) y las personas del cliente. */
    private async personas(storeId: string): Promise<{ equipo: Persona[]; cliente: Persona[]; principal: string | null }> {
        const [aCargo, admins, miembros] = await Promise.all([
            this.asignaciones.find({ where: { store: { id: storeId } }, relations: { user: true } }),
            this.users.find({ where: { role: UserRole.ADMIN, isActive: true }, select: { id: true, name: true, lastName: true } }),
            this.miembros.find({ where: { store: { id: storeId } }, relations: { user: true } }),
        ]);
        const persona = (u: User): Persona => ({ id: u.id, nombre: `${u.name ?? ''} ${u.lastName ?? ''}`.trim() });
        const equipo = [...new Map([...aCargo.map((x) => x.user), ...admins].map((u) => [u.id, persona(u)])).values()];
        const deSynkro = new Set(equipo.map((p) => p.id));
        return {
            equipo,
            cliente: miembros.filter((x) => !deSynkro.has(x.user.id)).map((x) => persona(x.user)),
            principal: aCargo.find((x) => x.principal)?.user.id ?? null,
        };
    }

    /** Los títulos de lo abierto y de lo terminado hace poco: contra eso se comprueba que no se cree dos veces lo mismo. */
    private async titulosExistentes(storeId: string): Promise<string[]> {
        const desde = new Date(Date.now() - 30 * 24 * 3600 * 1000);
        const filas = await this.tareas.find({ where: { store: { id: storeId } }, select: { id: true, title: true, status: true, completedAt: true, createdAt: true }, order: { createdAt: 'DESC' }, take: 300 });
        return filas.filter((t) => t.status !== 'listo' || (t.completedAt && t.completedAt > desde)).map((t) => t.title);
    }

    private async crearPendientes(m: Meeting, propuestos: PendienteDeReunion[]): Promise<void> {
        if (!propuestos.length || (await this.tareas.count({ where: { meeting: { id: m.id } } }))) return;
        // La IA ya sabe cuáles existen, pero no se confía solo en eso.
        const { quedan: pendientes, quitados } = sinRepetidos(propuestos, await this.titulosExistentes(m.store.id));
        if (quitados) this.logger.log(`Reunión ${m.id}: ${quitados} pendiente(s) ya existían y no se repitieron.`);
        if (!pendientes.length) return;
        const { equipo, cliente, principal } = await this.personas(m.store.id);
        await this.tareas.save(pendientes.map((p) => {
            // Solo se asigna por nombre si ese nombre señala a una única persona del lado al que le toca.
            const nombrado = p.quien ? personaNombrada(p.quien, p.lado === 'synkro' ? equipo : cliente)?.id ?? null : null;
            const asignado = nombrado ?? (p.lado === 'synkro' ? principal : null);
            return this.tareas.create({
                store: { id: m.store.id } as Store,
                meeting: { id: m.id } as Meeting,
                project: null,
                title: p.titulo,
                // Si se nombró a alguien que no es del equipo, queda dicho para quien lo revise.
                description: [p.detalle, p.quien && !nombrado ? `Se nombró a: ${p.quien}.` : null].filter(Boolean).join(' ') || null,
                quote: p.cita,
                status: 'por_hacer',
                side: p.lado,
                assignee: asignado ? ({ id: asignado } as User) : null,
                executor: p.ejecutor,
                origin: 'reunion',
                visibleToClient: true,
                needsConfirmation: p.porConfirmar || (!!p.quien && !nombrado),
                createdById: m.createdBy?.id ?? null,
            });
        }));
    }

    /** Reuniones que ya pasaron (o ya procesadas), con su resumen. Sin el texto completo. */
    async realizadas(storeId: string, ahora = new Date()) {
        const filas = await this.reuniones.find({ where: { store: { id: storeId }, status: 'agendada' }, relations: { createdBy: true }, order: { startAt: 'DESC' }, take: 40 });
        return filas
            .filter((m) => m.endAt <= ahora || m.transcriptStatus === 'lista')
            .map((m) => ({
                id: m.id,
                reasonLabel: motivoDe(m.reason),
                startAt: m.startAt,
                status: m.transcriptStatus,
                summary: m.summary,
                keyPoints: m.keyPoints ?? [],
                hasTranscript: !!m.transcript,
            }));
    }

    private async reunionDe(storeId: string, id: string): Promise<Meeting> {
        const m = UUID.test(id ?? '') ? await this.reuniones.findOne({ where: { id, store: { id: storeId }, status: 'agendada' } }) : null;
        if (!m) throw new NotFoundException('Reunión no encontrada.');
        return m;
    }

    private async esAgencia(userId: string, storeId: string): Promise<boolean> {
        const user = await this.users.findOne({ where: { id: userId }, select: { id: true, role: true } });
        return user?.role === UserRole.ADMIN || this.asignaciones.exist({ where: { store: { id: storeId }, user: { id: userId } } });
    }

    /**
     * La página de una reunión: resumen, quién habló y los acuerdos que salieron de ella. El cliente solo ve los acuerdos
     * marcados como visibles; una tienda sin gestión no muestra acuerdos.
     */
    async detalle(userId: string, storeId: string, id: string) {
        const m = await this.reunionDe(storeId, id);
        const [store, agencia, voces] = [
            await this.stores.findOne({ where: { id: storeId }, select: { id: true, managed: true } }),
            await this.esAgencia(userId, storeId),
            quienesHablan(m.transcript ?? ''),
        ];
        const { equipo, cliente } = voces.length ? await this.personas(storeId) : { equipo: [], cliente: [] };
        const tareas = store?.managed
            ? await this.tareas.find({
                where: { meeting: { id: m.id }, store: { id: storeId }, ...(agencia ? {} : { visibleToClient: true }) },
                relations: { assignee: true, project: true },
                order: { createdAt: 'ASC' },
            })
            : [];
        return {
            id: m.id,
            reasonLabel: motivoDe(m.reason),
            startAt: m.startAt,
            endAt: m.endAt,
            status: m.transcriptStatus,
            summary: m.summary,
            keyPoints: m.keyPoints ?? [],
            hasTranscript: !!m.transcript,
            agencia,
            participantes: voces.map((nombre) => ({ nombre, lado: ladoDe(nombre, equipo, cliente) })),
            acuerdos: tareas.map((t) => ({
                id: t.id,
                title: t.title,
                status: t.status,
                side: t.side,
                assigneeName: t.assignee ? `${t.assignee.name ?? ''} ${t.assignee.lastName ?? ''}`.trim() : null,
                needsConfirmation: t.needsConfirmation,
                quote: t.quote ?? null,
                dueDate: t.dueDate,
                projectName: t.project?.name ?? null,
            })),
        };
    }

    async texto(storeId: string, id: string) {
        const m = await this.reunionDe(storeId, id);
        return { transcript: m.transcript ?? '' };
    }

    /** «Buscar ahora», para la agencia: no espera al horario ni al temporizador. */
    async buscarAhora(userId: string, storeId: string, id: string) {
        if (!(await this.esAgencia(userId, storeId))) {
            throw new ForbiddenException('Solo el equipo de Synkro puede pedirlo.');
        }
        await this.reunionDe(storeId, id);
        if (!(await this.stores.exist({ where: { id: storeId } }))) throw new NotFoundException('Tienda no encontrada.');
        if (!(await this.google.disponible())) throw new BadRequestException('La cuenta de Google no está conectada.');
        return { status: await this.procesar(id) };
    }
}
