import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { MailService } from '../mail/mail.service';
import { StoreAssignment } from '../stores/entities/store-assignment.entity';
import { StoreMember } from '../stores/entities/store-member.entity';
import { Store } from '../stores/entities/store.entity';
import { permisosEfectivos } from '../stores/permissions';
import { User } from '../users/entities/user.entity';
import { textoLimpio } from './espacio';
import { cuandoSePregunta, HORA_DEL_CHECKIN, MAXIMO_DE_CHECKINS_POR_PROYECTO, rondaAnterior, rondaDe, respuestasDeRonda } from './checkins';
import { StrategyCheckin, StrategyCheckinAnswer } from './entities/strategy-checkin.entity';
import { StrategyProject } from './entities/strategy-project.entity';
import { EstrategiaService } from './estrategia.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOLO_AGENCIA = 'Solo el equipo de Synkro prepara los check-ins.';
const SIN_PERMISO = 'Tu rol no puede responder aquí. Pídele al dueño de la tienda que lo habilite.';
const CADA = 10 * 60 * 1000;

const nombreDe = (u?: { name?: string; lastName?: string; email?: string } | null) => (u ? `${u.name ?? ''} ${u.lastName ?? ''}`.trim() || u.email || null : null);

/**
 * Check-ins semanales de un proyecto: una pregunta que se manda sola por correo el día elegido a las 9:00 (Lima) a quienes llevan el
 * proyecto, y que cada uno contesta en el espacio del proyecto. Las respuestas se agrupan por ronda (la semana de esa pregunta).
 */
@Injectable()
export class CheckinsService implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(CheckinsService.name);
    private temporizador: NodeJS.Timeout | null = null;

    constructor(
        @InjectRepository(StrategyCheckin) private readonly checkins: Repository<StrategyCheckin>,
        @InjectRepository(StrategyCheckinAnswer) private readonly respuestas: Repository<StrategyCheckinAnswer>,
        @InjectRepository(StrategyProject) private readonly proyectos: Repository<StrategyProject>,
        @InjectRepository(Store) private readonly stores: Repository<Store>,
        private readonly estrategia: EstrategiaService,
        @Optional() @InjectRepository(StoreMember) private readonly miembros?: Repository<StoreMember>,
        @Optional() @InjectRepository(StoreAssignment) private readonly asignaciones?: Repository<StoreAssignment>,
        @Optional() private readonly mail?: MailService,
    ) { }

    onModuleInit() {
        if (process.env.JEST_WORKER_ID) return;
        this.temporizador = setInterval(() => void this.enviarPendientes().catch((e) => this.logger.error(e?.message)), CADA);
        this.temporizador.unref?.();
    }

    onModuleDestroy() {
        if (this.temporizador) clearInterval(this.temporizador);
    }

    private async proyecto(storeId: string, projectId: string): Promise<StrategyProject> {
        await this.estrategia.exigirGestionada(storeId);
        const p = UUID.test(projectId ?? '') ? await this.proyectos.findOne({ where: { id: projectId, store: { id: storeId } } }) : null;
        if (!p) throw new NotFoundException('Proyecto no encontrado.');
        return p;
    }

    async ver(userId: string, storeId: string, projectId: string, ahora = new Date()) {
        await this.proyecto(storeId, projectId);
        const agencia = await this.estrategia.esAgencia(userId, storeId);
        const filas = await this.checkins.find({ where: { project: { id: projectId } }, order: { createdAt: 'ASC' } });
        const todas = filas.length
            ? await this.respuestas.find({ where: filas.map((c) => ({ checkin: { id: c.id } })), relations: { author: true, checkin: true }, order: { createdAt: 'ASC' }, take: 500 })
            : [];
        return {
            puedeGestionar: agencia,
            checkins: filas.map((c) => {
                const ronda = rondaDe(ahora, c.weekday);
                const suyas = todas.filter((r) => r.checkin.id === c.id).map((r) => ({ id: r.id, round: r.round, body: r.body, authorId: r.author?.id ?? null, authorName: nombreDe(r.author), side: r.side, createdAt: r.createdAt }));
                return {
                    id: c.id,
                    question: c.question,
                    weekday: c.weekday,
                    cuando: cuandoSePregunta(c.weekday),
                    ronda,
                    respuestas: respuestasDeRonda(suyas, ronda, userId),
                    anteriores: respuestasDeRonda(suyas, rondaAnterior(ronda), userId),
                };
            }),
        };
    }

    async crear(userId: string, storeId: string, projectId: string, dto: { question: string; weekday: number }, ahora = new Date()) {
        await this.proyecto(storeId, projectId);
        if (!(await this.estrategia.esAgencia(userId, storeId))) throw new ForbiddenException(SOLO_AGENCIA);
        const pregunta = textoLimpio(dto.question, 200);
        if (!pregunta || pregunta.length < 5) throw new BadRequestException('Escribe la pregunta del check-in.');
        if (!Number.isInteger(dto.weekday) || dto.weekday < 1 || dto.weekday > 7) throw new BadRequestException('Elige un día de la semana.');
        if ((await this.checkins.count({ where: { project: { id: projectId } } })) >= MAXIMO_DE_CHECKINS_POR_PROYECTO) {
            throw new BadRequestException(`Un proyecto admite hasta ${MAXIMO_DE_CHECKINS_POR_PROYECTO} check-ins.`);
        }
        // Empieza con la ronda de hoy ya «enviada»: el primer aviso sale la próxima vez que toque, no al guardarlo.
        const guardado = await this.checkins.save(this.checkins.create({
            store: { id: storeId } as Store, project: { id: projectId } as StrategyProject, question: pregunta, weekday: dto.weekday,
            lastRound: rondaDe(ahora, dto.weekday), createdBy: { id: userId } as User,
        }));
        return { id: guardado.id };
    }

    async borrar(userId: string, storeId: string, projectId: string, id: string) {
        await this.proyecto(storeId, projectId);
        if (!(await this.estrategia.esAgencia(userId, storeId))) throw new ForbiddenException(SOLO_AGENCIA);
        const r = UUID.test(id ?? '') ? await this.checkins.delete({ id, project: { id: projectId } }) : { affected: 0 };
        if (!r.affected) throw new NotFoundException('Check-in no encontrado.');
        return { deleted: true };
    }

    /** Responde la ronda de hoy; si esa persona ya había respondido, cambia su respuesta. */
    async responder(userId: string, storeId: string, projectId: string, id: string, texto: string, permisos?: readonly string[], ahora = new Date()) {
        await this.proyecto(storeId, projectId);
        const agencia = await this.estrategia.esAgencia(userId, storeId);
        if (!agencia && !permisos?.includes('solicitudes.crear')) throw new ForbiddenException(SIN_PERMISO);
        const c = UUID.test(id ?? '') ? await this.checkins.findOne({ where: { id, project: { id: projectId } } }) : null;
        if (!c) throw new NotFoundException('Check-in no encontrado.');
        const body = textoLimpio(texto, 1500);
        if (!body) throw new BadRequestException('Escribe tu respuesta.');
        const round = rondaDe(ahora, c.weekday);
        const donde = { checkin: { id: c.id }, author: { id: userId }, round };
        const ya = await this.respuestas.findOne({ where: donde });
        if (ya) {
            await this.respuestas.update({ id: ya.id }, { body });
            return { id: ya.id, cambiada: true };
        }
        try {
            const guardada = await this.respuestas.save(this.respuestas.create({ checkin: { id: c.id } as StrategyCheckin, author: { id: userId } as User, side: agencia ? 'synkro' : 'cliente', round, body }));
            return { id: guardada.id, cambiada: false };
        } catch (e: any) {
            // Dos envíos a la vez: gana el primero y el segundo cambia el texto.
            if (e?.code !== '23505') throw e;
            await this.respuestas.update(donde, { body });
            return { cambiada: true };
        }
    }

    /** Quienes contestan un check-in: el equipo a cargo de la tienda y el cliente con permiso de enviar solicitudes. */
    private async quienResponde(storeId: string): Promise<string[]> {
        if (!this.miembros || !this.asignaciones) return [];
        const [miembros, aCargo] = await Promise.all([
            this.miembros.find({ where: { store: { id: storeId } }, relations: { user: true, customRole: true } }),
            this.asignaciones.find({ where: { store: { id: storeId } }, relations: { user: true } }),
        ]);
        const correos = [
            ...aCargo.filter((a) => a.user.isActive !== false).map((a) => a.user.email),
            ...miembros.filter((x) => x.user.isActive !== false && permisosEfectivos(x.role, x.customRole).includes('solicitudes.crear')).map((x) => x.user.email),
        ];
        return [...new Set(correos.map((c) => (c ?? '').trim().toLowerCase()).filter(Boolean))];
    }

    /**
     * Manda el aviso de la ronda que acaba de empezar. Cada check-in se toma de forma atómica (se anota la ronda antes de enviar):
     * aunque haya dos servidores o dos pasadas seguidas, el aviso sale una sola vez.
     */
    async enviarPendientes(ahora = new Date()): Promise<number> {
        if (!this.mail) return 0;
        const todos = await this.checkins.find({ relations: { project: true, store: true } });
        let enviados = 0;
        for (const c of todos) {
            const ronda = rondaDe(ahora, c.weekday, HORA_DEL_CHECKIN);
            if (c.lastRound === ronda) continue;
            const tomado = await this.checkins.createQueryBuilder().update().set({ lastRound: ronda })
                .where('id = :id AND ("lastRound" IS NULL OR "lastRound" <> :ronda)', { id: c.id, ronda }).execute();
            if (!tomado.affected) continue;
            try {
                for (const correo of await this.quienResponde(c.store.id)) {
                    await this.mail.sendAvisoDeEstrategia(correo, {
                        storeName: c.store.name,
                        subject: `Check-in de «${c.project.name}»: ${c.question}`,
                        heading: 'Check-in semanal',
                        intro: `Es la pregunta de esta semana del proyecto «${c.project.name}». Contéstala en un minuto desde Estrategia → Proyectos → Espacio del proyecto.`,
                        title: c.question,
                        lines: [],
                        comment: null,
                    }).then(() => { enviados += 1; }).catch((e) => this.logger.error(`No se pudo mandar el check-in a ${correo}: ${e?.message}`));
                }
            } catch (e: any) {
                this.logger.error(`No se pudo mandar el check-in ${c.id}: ${e?.message}`);
            }
        }
        return enviados;
    }
}
