import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Store } from '../stores/entities/store.entity';
import { StoreAssignment } from '../stores/entities/store-assignment.entity';
import { StoreMember } from '../stores/entities/store-member.entity';
import { NOMBRE_DE_ROL_DE_FABRICA, permisosEfectivos } from '../stores/permissions';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../users/user-role';
import { ActualizarTareaDto, CrearTareaDto } from './dto/tarea.dto';
import { StrategyProject } from './entities/strategy-project.entity';
import { ESTADOS_DE_TAREA, StrategyTask } from './entities/strategy-task.entity';
import { MailService } from '../mail/mail.service';
import { SolicitudesService } from './solicitudes.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SIN_GESTION = 'Esta tienda no está en gestión.';
export const SOLO_AGENCIA = 'Solo el equipo de Synkro puede crear o cambiar los pendientes.';
export const NO_APRUEBA = 'Las entregas las aprueban el cliente o el responsable de la tienda.';

const nombreDe = (u?: { name?: string; lastName?: string } | null) => (u ? `${u.name ?? ''} ${u.lastName ?? ''}`.trim() : null);

/** La fecha de hoy en Lima (AAAA-MM-DD): lo vencido se cuenta con el día de la agencia, no con el del servidor. */
export const hoyEnLima = (ahora = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(ahora);

export const estaVencida = (t: { dueDate: string | null; status: string }, hoy = hoyEnLima()) => t.status !== 'listo' && !!t.dueDate && t.dueDate < hoy;

/** Las cifras de un conjunto de tareas: cuántas hay en cada estado, el avance y lo que pide atención. */
export function resumenDeTareas(tareas: readonly Pick<StrategyTask, 'status' | 'dueDate' | 'needsConfirmation'>[], hoy = hoyEnLima()) {
    const porEstado = Object.fromEntries(ESTADOS_DE_TAREA.map((e) => [e, tareas.filter((t) => t.status === e).length]));
    return {
        total: tareas.length,
        porEstado,
        avance: tareas.length ? Math.round((porEstado.listo / tareas.length) * 100) : null,
        vencidas: tareas.filter((t) => estaVencida(t, hoy)).length,
        porConfirmar: tareas.filter((t) => t.needsConfirmation && t.status !== 'listo').length,
    };
}

/**
 * Pendientes de las tiendas gestionadas (docs/modulo-gestion-estrategia.md). Crear, cambiar y borrar es solo de la agencia
 * (superadmin o responsable de esa tienda), y por eso NO es un permiso del catálogo: el dueño de la tienda tiene todos esos.
 * El cliente ve lo marcado como visible y nunca las notas internas.
 */
@Injectable()
export class EstrategiaService {
    constructor(
        @InjectRepository(StrategyTask) private readonly tareas: Repository<StrategyTask>,
        @InjectRepository(Store) private readonly stores: Repository<Store>,
        @InjectRepository(StoreAssignment) private readonly asignaciones: Repository<StoreAssignment>,
        @InjectRepository(StoreMember) private readonly miembros: Repository<StoreMember>,
        @InjectRepository(User) private readonly users: Repository<User>,
        @InjectRepository(StrategyProject) private readonly proyectos: Repository<StrategyProject>,
        @Optional() private readonly solicitudes?: SolicitudesService,
        @Optional() private readonly mail?: MailService,
    ) { }

    /** Una entrega quedó esperando la aprobación del cliente: le llega un correo a quienes pueden aprobar. */
    private async avisarRevision(storeId: string, title: string, description: string | null): Promise<void> {
        try {
            if (!this.mail) return;
            const [store, miembros, aCargo] = await Promise.all([
                this.stores.findOne({ where: { id: storeId }, select: { id: true, name: true } }),
                this.miembros.find({ where: { store: { id: storeId } }, relations: { user: true, customRole: true } }),
                this.asignaciones.find({ where: { store: { id: storeId } }, relations: { user: true } }),
            ]);
            const deSynkro = new Set(aCargo.map((a) => a.user.id));
            for (const x of miembros) {
                if (x.user.role === UserRole.ADMIN || deSynkro.has(x.user.id) || x.user.isActive === false || !x.user.email) continue;
                if (!permisosEfectivos(x.role, x.customRole).includes('estrategia.aprobar')) continue;
                await this.mail.sendAvisoDeEstrategia(x.user.email, {
                    storeName: store?.name ?? 'tu tienda',
                    subject: `Espera tu aprobación: ${title}`,
                    heading: 'Por aprobar',
                    intro: 'El equipo de Synkro dejó una entrega lista para que la revises. Puedes aprobarla o pedir cambios desde Estrategia.',
                    title,
                    lines: description ? [description.slice(0, 300)] : [],
                    comment: null,
                }).catch(() => undefined);
            }
        } catch {
            // El correo no deshace ni frena el cambio de estado.
        }
    }


    private async esSuperadmin(userId: string): Promise<boolean> {
        return (await this.users.findOne({ where: { id: userId }, select: { id: true, role: true } }))?.role === UserRole.ADMIN;
    }

    async esAgencia(userId: string, storeId: string): Promise<boolean> {
        if (await this.esSuperadmin(userId)) return true;
        return this.asignaciones.exist({ where: { store: { id: storeId, managed: true }, user: { id: userId } } });
    }

    async exigirGestionada(storeId: string): Promise<void> {
        const store = await this.stores.findOne({ where: { id: storeId }, select: { id: true, managed: true } });
        if (!store?.managed) throw new ForbiddenException(SIN_GESTION);
    }

    async exigirAgencia(userId: string, storeId: string): Promise<void> {
        await this.exigirGestionada(storeId);
        if (!(await this.esAgencia(userId, storeId))) throw new ForbiddenException(SOLO_AGENCIA);
    }

    private vista(t: StrategyTask, agencia: boolean) {
        const base = {
            id: t.id,
            title: t.title,
            description: t.description,
            status: t.status,
            side: t.side,
            assigneeId: t.assignee?.id ?? null,
            assigneeName: nombreDe(t.assignee),
            executor: t.executor,
            origin: t.origin,
            quote: t.quote ?? null,
            projectId: t.project?.id ?? null,
            dueDate: t.dueDate,
            vencida: estaVencida(t),
            needsConfirmation: t.needsConfirmation,
            reviewComment: t.reviewComment,
            reviewedAt: t.reviewedAt,
            completedAt: t.completedAt,
        };
        return agencia ? { ...base, internalNote: t.internalNote, visibleToClient: t.visibleToClient } : base;
    }

    private async tarea(storeId: string, id: string): Promise<StrategyTask> {
        const t = UUID.test(id ?? '') ? await this.tareas.findOne({ where: { id, store: { id: storeId } }, relations: { assignee: true, project: true } }) : null;
        if (!t) throw new NotFoundException('Pendiente no encontrado.');
        return t;
    }

    /** El tablero de una tienda: sus pendientes, sus cifras y, para la agencia, a quién se puede asignar. */
    async tablero(userId: string, storeId: string, comoCliente = false) {
        await this.exigirGestionada(storeId);
        const agencia = !comoCliente && (await this.esAgencia(userId, storeId));
        const filas = await this.tareas.find({
            where: { store: { id: storeId }, ...(agencia ? {} : { visibleToClient: true }) },
            relations: { assignee: true, project: true },
            order: { createdAt: 'DESC' },
        });
        return {
            agencia,
            revisa: await this.puedeRevisar(userId, storeId),
            resumen: resumenDeTareas(filas),
            // «mia»: la creó quien mira, así que puede cambiarla (el cliente solo cambia lo que él creó).
            tareas: filas.map((t) => ({ ...this.vista(t, agencia), mia: t.createdById === userId })),
            ...(agencia
                ? { personas: await this.personas(userId, storeId) }
                // El cliente solo necesita a quién de su equipo puede asignarle una tarea.
                : { equipo: (await this.personas(userId, storeId)).cliente.map((p) => ({ id: p.id, name: p.name })) }),
        };
    }

    /** A quién se puede asignar un pendiente: los responsables y quien está creando (lado agencia), los miembros (lado cliente). */
    private async personas(userId: string, storeId: string) {
        const [aCargo, miembros, yo] = await Promise.all([
            this.asignaciones.find({ where: { store: { id: storeId } }, relations: { user: true }, order: { principal: 'DESC', createdAt: 'ASC' } }),
            this.miembros.find({ where: { store: { id: storeId } }, relations: { user: true, customRole: true }, order: { createdAt: 'ASC' } }),
            this.users.findOne({ where: { id: userId }, select: { id: true, name: true, lastName: true } }),
        ]);
        const deLaAgencia = new Set(aCargo.map((a) => a.user.id));
        // El cliente son los miembros de la tienda que no son de Synkro: ni superadmins ni responsables (salvo en su propia tienda).
        const cliente = miembros
            .filter((m) => m.user.role !== UserRole.ADMIN && (m.role === 'owner' || !deLaAgencia.has(m.user.id)))
            .map((m) => ({
                id: m.user.id,
                name: nombreDe(m.user)!,
                email: m.user.email,
                rol: m.customRole?.name ?? NOMBRE_DE_ROL_DE_FABRICA[m.role],
                aprueba: permisosEfectivos(m.role, m.customRole).includes('estrategia.aprobar'),
            }));
        const synkro = aCargo.map((a) => ({ id: a.user.id, name: nombreDe(a.user)!, principal: a.principal }));
        if (yo && !synkro.some((p) => p.id === yo.id)) synkro.push({ id: yo.id, name: nombreDe(yo)!, principal: false });
        return { synkro, cliente };
    }

    /** Quién queda asignado. Sin decirlo, lo del equipo va al responsable principal (o a Synkro si no hay nadie). */
    private async resolverAsignado(userId: string, storeId: string, side: string, assigneeId: string | null | undefined): Promise<User | null> {
        const personas = await this.personas(userId, storeId);
        if (assigneeId === undefined) {
            const principal = side === 'synkro' ? personas.synkro.find((p) => p.principal) : undefined;
            return principal ? ({ id: principal.id } as User) : null;
        }
        if (assigneeId === null) return null;
        const permitidos = side === 'cliente' ? personas.cliente : personas.synkro;
        if (!permitidos.some((p) => p.id === assigneeId)) {
            throw new BadRequestException(side === 'cliente' ? 'Esa persona no es del equipo del cliente.' : 'Esa persona no está a cargo de esta tienda.');
        }
        return { id: assigneeId } as User;
    }

    /** El proyecto tiene que ser de esta misma tienda. */
    private async proyectoDe(storeId: string, projectId: string | null | undefined): Promise<StrategyProject | null> {
        if (!projectId) return null;
        const p = await this.proyectos.findOne({ where: { id: projectId, store: { id: storeId } } });
        if (!p) throw new BadRequestException('Ese proyecto no es de esta tienda.');
        return p;
    }

    /** Quién puede llevar un proyecto: alguien de la agencia a cargo de la tienda (o quien lo está creando). */
    responsableDeProyecto(userId: string, storeId: string, ownerId: string | null): Promise<User | null> {
        return this.resolverAsignado(userId, storeId, 'synkro', ownerId);
    }

    private limpio(texto: string | undefined): string | null {
        return (texto ?? '').trim() || null;
    }

    /**
     * El cliente con permiso de enviar solicitudes puede crear una tarea y asignarla a alguien de su equipo o a Synkro. Lo demás
     * (notas internas, visibilidad, proyecto, quién la ejecuta) es de la agencia y aquí se ignora.
     */
    private async crearComoCliente(userId: string, storeId: string, dto: CrearTareaDto, permisos?: readonly string[]) {
        if (!permisos?.includes('solicitudes.crear')) throw new ForbiddenException(SOLO_AGENCIA);
        const title = dto.title.trim();
        if (title.length < 3) throw new BadRequestException('Ponle un título a la tarea.');
        const side = dto.side ?? 'cliente';
        // Lo de Synkro va al responsable principal: el cliente no elige a quién de la agencia.
        const assignee = side === 'synkro' ? await this.resolverAsignado(userId, storeId, 'synkro', undefined) : await this.resolverAsignado(userId, storeId, 'cliente', dto.assigneeId ?? null);
        const guardada = await this.tareas.save(this.tareas.create({
            store: { id: storeId } as Store,
            title,
            description: this.limpio(dto.description),
            status: 'por_hacer',
            side,
            assignee,
            executor: 'persona',
            project: null,
            origin: 'cliente',
            dueDate: dto.dueDate ?? null,
            visibleToClient: true,
            needsConfirmation: false,
            completedAt: null,
            createdById: userId,
        }));
        if (side === 'synkro') void this.solicitudes?.avisarTareaDelCliente(storeId, userId, title, this.limpio(dto.description)).catch(() => undefined);
        return this.vista(await this.tarea(storeId, guardada.id), false);
    }

    /** El cliente cambia lo que creó, o mueve lo que le toca a su lado; nunca lo que está en revisión (eso se aprueba o se devuelve). */
    private async actualizarComoCliente(userId: string, storeId: string, id: string, dto: ActualizarTareaDto, permisos?: readonly string[]) {
        const t = await this.tarea(storeId, id);
        if (!t.visibleToClient) throw new NotFoundException('Pendiente no encontrado.');
        const suya = t.createdById === userId;
        if (!permisos?.includes('solicitudes.crear') || (!suya && t.side !== 'cliente')) throw new ForbiddenException(SOLO_AGENCIA);
        if (t.status === 'revision_cliente') throw new BadRequestException('Esta entrega se revisa con «Aprobar» o «Pedir cambios».');
        const cambiaTexto = dto.title !== undefined || dto.description !== undefined || dto.dueDate !== undefined || dto.assigneeId !== undefined;
        if (cambiaTexto && !suya) throw new ForbiddenException(SOLO_AGENCIA);
        if (dto.title !== undefined) {
            if (dto.title.trim().length < 3) throw new BadRequestException('Ponle un título a la tarea.');
            t.title = dto.title.trim();
        }
        if (dto.description !== undefined) t.description = this.limpio(dto.description);
        if (dto.dueDate !== undefined) t.dueDate = dto.dueDate;
        if (dto.assigneeId !== undefined && t.side === 'cliente') t.assignee = await this.resolverAsignado(userId, storeId, 'cliente', dto.assigneeId);
        if (dto.status !== undefined && dto.status !== t.status) {
            if (dto.status === 'revision_cliente') throw new ForbiddenException(SOLO_AGENCIA);
            t.status = dto.status;
            t.completedAt = dto.status === 'listo' ? new Date() : null;
        }
        await this.tareas.save(t);
        return this.vista(await this.tarea(storeId, id), false);
    }

    async crear(userId: string, storeId: string, dto: CrearTareaDto, permisos?: readonly string[]) {
        await this.exigirGestionada(storeId);
        if (!(await this.esAgencia(userId, storeId))) return this.crearComoCliente(userId, storeId, dto, permisos);
        const side = dto.side ?? 'synkro';
        const status = dto.status ?? 'por_hacer';
        const title = dto.title.trim();
        if (title.length < 3) throw new BadRequestException('Ponle un título al pendiente.');
        const guardada = await this.tareas.save(this.tareas.create({
            store: { id: storeId } as Store,
            title,
            description: this.limpio(dto.description),
            internalNote: this.limpio(dto.internalNote),
            status,
            side,
            assignee: await this.resolverAsignado(userId, storeId, side, dto.assigneeId),
            executor: dto.executor ?? 'persona',
            project: await this.proyectoDe(storeId, dto.projectId),
            origin: 'manual',
            dueDate: dto.dueDate ?? null,
            // Lo que espera al cliente tiene que verlo.
            visibleToClient: status === 'revision_cliente' || (dto.visibleToClient ?? true),
            needsConfirmation: dto.needsConfirmation ?? false,
            completedAt: status === 'listo' ? new Date() : null,
            createdById: userId,
        }));
        if (status === 'revision_cliente') void this.avisarRevision(storeId, title, this.limpio(dto.description));
        return this.vista(await this.tarea(storeId, guardada.id), true);
    }

    async actualizar(userId: string, storeId: string, id: string, dto: ActualizarTareaDto, permisos?: readonly string[]) {
        await this.exigirGestionada(storeId);
        if (!(await this.esAgencia(userId, storeId))) return this.actualizarComoCliente(userId, storeId, id, dto, permisos);
        const t = await this.tarea(storeId, id);
        if (dto.title !== undefined) {
            if (dto.title.trim().length < 3) throw new BadRequestException('Ponle un título al pendiente.');
            t.title = dto.title.trim();
        }
        if (dto.description !== undefined) t.description = this.limpio(dto.description);
        if (dto.internalNote !== undefined) t.internalNote = this.limpio(dto.internalNote);
        const cambiaDeLado = dto.side !== undefined && dto.side !== t.side;
        if (dto.side !== undefined) t.side = dto.side;
        // Al cambiar de lado, quien la tenía ya no vale: se vuelve a resolver.
        if (dto.assigneeId !== undefined || cambiaDeLado) t.assignee = await this.resolverAsignado(userId, storeId, t.side, dto.assigneeId);
        if (dto.executor !== undefined) t.executor = dto.executor;
        if (dto.projectId !== undefined) t.project = await this.proyectoDe(storeId, dto.projectId);
        if (dto.dueDate !== undefined) t.dueDate = dto.dueDate;
        if (dto.visibleToClient !== undefined) t.visibleToClient = dto.visibleToClient;
        if (dto.needsConfirmation !== undefined) t.needsConfirmation = dto.needsConfirmation;
        const entraEnRevision = dto.status === 'revision_cliente' && t.status !== 'revision_cliente';
        if (dto.status !== undefined && dto.status !== t.status) {
            // Sacarla de revisión como «lista» es aprobarla: solo quien puede aprobar, y queda registrado.
            if (t.status === 'revision_cliente' && dto.status === 'listo') {
                if (!(await this.puedeRevisar(userId, storeId))) throw new ForbiddenException(NO_APRUEBA);
                t.reviewedById = userId;
                t.reviewedAt = new Date();
            }
            t.status = dto.status;
            t.completedAt = dto.status === 'listo' ? new Date() : null;
        }
        if (t.status === 'revision_cliente') t.visibleToClient = true;
        await this.tareas.save(t);
        if (entraEnRevision) void this.avisarRevision(storeId, t.title, t.description);
        if (t.status === 'listo') await this.solicitudes?.alTerminarPendiente(t.id);
        return this.vista(await this.tarea(storeId, id), true);
    }

    async eliminar(userId: string, storeId: string, id: string, permisos?: readonly string[]) {
        await this.exigirGestionada(storeId);
        const t = await this.tarea(storeId, id);
        if (!(await this.esAgencia(userId, storeId))) {
            // El cliente borra solo lo que creó y todavía no está en revisión.
            if (!permisos?.includes('solicitudes.crear') || t.createdById !== userId || !t.visibleToClient) throw new ForbiddenException(SOLO_AGENCIA);
            if (t.status === 'revision_cliente') throw new BadRequestException('Esta entrega se revisa con «Aprobar» o «Pedir cambios».');
        }
        await this.tareas.delete({ id: t.id });
        return { removed: true };
    }

    /**
     * Quién da por buena una entrega: el cliente (miembro de la tienda) o el responsable asignado a ella. Un superadmin que no es
     * ninguna de las dos cosas entra como dueño a todo, pero no aprueba. (La ruta exige además `estrategia.aprobar`.)
     */
    private async puedeRevisar(userId: string, storeId: string): Promise<boolean> {
        if (await this.miembros.findOne({ where: { store: { id: storeId }, user: { id: userId } } })) return true;
        return this.asignaciones.exist({ where: { store: { id: storeId, managed: true }, user: { id: userId } } });
    }

    /** La revisión de una entrega. La ruta exige `estrategia.aprobar`. Aprobar la deja lista; pedir cambios la devuelve con un comentario. */
    async revisar(userId: string, storeId: string, id: string, aprobar: boolean, comentario?: string) {
        await this.exigirGestionada(storeId);
        if (!(await this.puedeRevisar(userId, storeId))) throw new ForbiddenException(NO_APRUEBA);
        const t = await this.tarea(storeId, id);
        const agencia = await this.esAgencia(userId, storeId);
        if (!t.visibleToClient && !agencia) throw new NotFoundException('Pendiente no encontrado.');
        const texto = this.limpio(comentario);
        if (!aprobar && !texto) throw new BadRequestException('Escribe qué cambios necesitas.');
        const ahora = new Date();
        // Solo si sigue esperando revisión: dos clics (o dos personas) no la revisan dos veces.
        const r = await this.tareas.update({ id: t.id, status: 'revision_cliente' }, {
            status: aprobar ? 'listo' : 'en_curso',
            reviewComment: texto,
            reviewedById: userId,
            reviewedAt: ahora,
            completedAt: aprobar ? ahora : null,
        });
        if (!r.affected) throw new BadRequestException('Este pendiente ya no está esperando revisión.');
        if (aprobar) await this.solicitudes?.alTerminarPendiente(t.id);
        return this.vista(await this.tarea(storeId, id), agencia);
    }

    /** Las tiendas gestionadas de quien pregunta: todas para el superadmin, las que tiene a cargo para un responsable. */
    async portafolio(userId: string) {
        const admin = await this.esSuperadmin(userId);
        const aCargo = admin ? [] : await this.asignaciones.find({ where: { user: { id: userId }, store: { managed: true } }, relations: { store: true } });
        if (!admin && !aCargo.length) return [];
        const tiendas = await this.stores.find({
            where: admin ? { managed: true } : { managed: true, id: In(aCargo.map((a) => a.store.id)) },
            relations: { owner: true },
            order: { name: 'ASC' },
        });
        if (!tiendas.length) return [];
        const ids = tiendas.map((t) => t.id);
        const [tareas, responsables] = await Promise.all([
            this.tareas.find({ where: { store: { id: In(ids) } }, relations: { store: true } }),
            this.asignaciones.find({ where: { store: { id: In(ids) } }, relations: { store: true, user: true }, order: { principal: 'DESC', createdAt: 'ASC' } }),
        ]);
        return tiendas.map((s) => ({
            id: s.id,
            name: s.name,
            account: s.owner?.nameCompany || nombreDe(s.owner) || '',
            responsables: responsables.filter((a) => a.store.id === s.id).map((a) => ({ userId: a.user.id, name: nombreDe(a.user)!, principal: a.principal })),
            ...resumenDeTareas(tareas.filter((t) => t.store.id === s.id)),
        }));
    }
}
