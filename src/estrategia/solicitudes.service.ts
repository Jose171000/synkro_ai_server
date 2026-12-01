import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, Repository } from 'typeorm';
import { MailService } from '../mail/mail.service';
import { Store } from '../stores/entities/store.entity';
import { StoreAssignment } from '../stores/entities/store-assignment.entity';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../users/user-role';
import { CrearSolicitudDto, ResponderSolicitudDto } from './dto/solicitud.dto';
import { StrategyRequest, TIPOS_GESTIONADA, TIPOS_SOLO_SYNC } from './entities/strategy-request.entity';
import { StrategyTask } from './entities/strategy-task.entity';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Tope por tienda y día: cada solicitud manda correos al equipo. */
export const MAXIMO_POR_DIA = 20;
const URGENCIA = { normal: 'Normal', semana: 'Esta semana', urgente: 'Urgente' } as const;

const nombreDe = (u?: { name?: string; lastName?: string } | null) => (u ? `${u.name ?? ''} ${u.lastName ?? ''}`.trim() : null);
const etiquetaDe = (tipo: string) => (TIPOS_GESTIONADA as Record<string, string>)[tipo] ?? (TIPOS_SOLO_SYNC as Record<string, string>)[tipo] ?? tipo;

/** El buzón del equipo (variable `SOLICITUDES_CORREOS`, separada por comas). */
export const buzonDelEquipo = () => (process.env.SOLICITUDES_CORREOS || 'synkroaiecom@gmail.com').split(',').map((c) => c.trim().toLowerCase()).filter(Boolean);

/**
 * Solicitudes del cliente a la agencia. En una tienda gestionada cada una nace además como pendiente del responsable principal; al
 * quedar listo ese pendiente, la solicitud se cierra y se avisa a quien la pidió. En solo sincronización las atiende el superadmin.
 */
@Injectable()
export class SolicitudesService {
    private readonly logger = new Logger(SolicitudesService.name);

    constructor(
        @InjectRepository(StrategyRequest) private readonly solicitudes: Repository<StrategyRequest>,
        @InjectRepository(StrategyTask) private readonly tareas: Repository<StrategyTask>,
        @InjectRepository(Store) private readonly stores: Repository<Store>,
        @InjectRepository(StoreAssignment) private readonly asignaciones: Repository<StoreAssignment>,
        @InjectRepository(User) private readonly users: Repository<User>,
        private readonly mail: MailService,
    ) { }

    private async tienda(storeId: string): Promise<Store> {
        const store = await this.stores.findOne({ where: { id: storeId } });
        if (!store) throw new NotFoundException('Tienda no encontrada.');
        return store;
    }

    private vista(s: StrategyRequest) {
        return {
            id: s.id,
            type: s.type,
            typeLabel: etiquetaDe(s.type),
            title: s.title,
            description: s.description,
            urgency: s.urgency,
            status: s.status,
            response: s.response,
            createdBy: nombreDe(s.createdBy),
            createdAt: s.createdAt,
            closedAt: s.closedAt,
        };
    }

    async listar(storeId: string) {
        const store = await this.tienda(storeId);
        const filas = await this.solicitudes.find({ where: { store: { id: storeId } }, relations: { createdBy: true }, order: { createdAt: 'DESC' }, take: 100 });
        return { managed: store.managed, tipos: store.managed ? TIPOS_GESTIONADA : TIPOS_SOLO_SYNC, solicitudes: filas.map((s) => this.vista(s)) };
    }

    /** Superadmins, responsables de la tienda y el buzón del equipo; sin repetidos y sin quien la envía. */
    async destinatarios(storeId: string, sinCorreo?: string): Promise<string[]> {
        const [admins, aCargo] = await Promise.all([
            this.users.find({ where: { role: UserRole.ADMIN, isActive: true }, select: { id: true, email: true } }),
            this.asignaciones.find({ where: { store: { id: storeId } }, relations: { user: true } }),
        ]);
        const correos = [...buzonDelEquipo(), ...admins.map((u) => u.email), ...aCargo.filter((a) => a.user.isActive).map((a) => a.user.email)]
            .map((c) => (c ?? '').trim().toLowerCase())
            .filter((c) => c && c !== sinCorreo?.toLowerCase());
        return [...new Set(correos)];
    }

    async crear(userId: string, storeId: string, dto: CrearSolicitudDto) {
        const store = await this.tienda(storeId);
        const tipos: Record<string, string> = store.managed ? TIPOS_GESTIONADA : TIPOS_SOLO_SYNC;
        if (!tipos[dto.type]) throw new BadRequestException('Ese tipo de solicitud no está disponible para esta tienda.');
        const title = dto.title.trim();
        const description = dto.description.trim();
        if (title.length < 3 || description.length < 3) throw new BadRequestException('Cuéntanos qué necesitas.');

        const desde = new Date(Date.now() - 24 * 3600 * 1000);
        if ((await this.solicitudes.count({ where: { store: { id: storeId }, createdAt: MoreThan(desde) } })) >= MAXIMO_POR_DIA) {
            throw new BadRequestException('Esta tienda ya envió muchas solicitudes hoy. Escríbenos o vuelve a intentarlo mañana.');
        }

        let task: StrategyTask | null = null;
        if (store.managed) {
            const principal = await this.asignaciones.findOne({ where: { store: { id: storeId }, principal: true }, relations: { user: true } });
            task = await this.tareas.save(this.tareas.create({
                store: { id: storeId } as Store,
                title,
                description,
                status: 'por_hacer',
                side: 'synkro',
                origin: 'solicitud',
                assignee: principal ? ({ id: principal.user.id } as User) : null,
                project: null,
                visibleToClient: true,
                createdById: userId,
            }));
        }
        const guardada = await this.solicitudes.save(this.solicitudes.create({
            store: { id: storeId } as Store,
            createdBy: { id: userId } as User,
            type: dto.type,
            title,
            description,
            urgency: dto.urgency ?? 'normal',
            status: 'recibida',
            task,
        }));

        const quien = await this.users.findOne({ where: { id: userId }, select: { id: true, name: true, lastName: true, email: true } });
        // Los correos no bloquean ni deshacen la solicitud: ya quedó registrada.
        void this.avisarAlEquipo(storeId, {
            storeName: store.name,
            managed: store.managed,
            typeLabel: tipos[dto.type],
            title,
            description,
            urgency: URGENCIA[dto.urgency ?? 'normal'],
            from: `${nombreDe(quien) ?? ''} (${quien?.email ?? ''})`.trim(),
        }, quien?.email);
        return this.vista((await this.solicitudes.findOne({ where: { id: guardada.id }, relations: { createdBy: true } }))!);
    }

    private async avisarAlEquipo(storeId: string, datos: Parameters<MailService['sendStrategyRequest']>[1], sinCorreo?: string) {
        try {
            for (const correo of await this.destinatarios(storeId, sinCorreo)) {
                await this.mail.sendStrategyRequest(correo, datos).catch((e) => this.logger.error(`No se pudo avisar a ${correo}: ${e?.message}`));
            }
        } catch (e: any) {
            this.logger.error(`No se pudo avisar de la solicitud: ${e?.message}`);
        }
    }

    /** El cliente asignó una tarea al equipo de Synkro: llega el aviso al buzón, a los superadmins y a los responsables. */
    async avisarTareaDelCliente(storeId: string, userId: string, title: string, description: string | null): Promise<void> {
        const [store, autor] = await Promise.all([this.stores.findOne({ where: { id: storeId } }), this.users.findOne({ where: { id: userId }, select: { id: true, name: true, lastName: true, email: true } })]);
        await this.avisarAlEquipo(
            storeId,
            { storeName: store?.name ?? 'una tienda', managed: true, typeLabel: 'Tarea asignada por el cliente', title, description: description || '(sin descripción)', urgency: 'Normal', from: nombreDe(autor) || 'el cliente' },
            autor?.email,
        );
    }

    private async avisarCierre(s: StrategyRequest) {
        const correo = s.createdBy?.email;
        if (!correo) return;
        await this.mail
            .sendStrategyRequestDone(correo, { name: s.createdBy!.name, storeName: s.store.name, title: s.title, response: s.response })
            .catch((e) => this.logger.error(`No se pudo avisar a ${correo} del cierre: ${e?.message}`));
    }

    /** Cuando el pendiente que nació de una solicitud queda listo, la solicitud se cierra y se avisa (una sola vez). */
    async alTerminarPendiente(taskId: string): Promise<void> {
        const s = await this.solicitudes.findOne({ where: { task: { id: taskId }, status: In(['recibida', 'en_proceso']) }, relations: { createdBy: true, store: true } });
        if (!s) return;
        const r = await this.solicitudes.update({ id: s.id, status: s.status }, { status: 'terminada', closedAt: new Date() });
        if (r.affected) void this.avisarCierre(s);
    }

    /** La bandeja del superadmin: lo abierto de todas las tiendas, lo urgente primero. */
    async bandeja() {
        const filas = await this.solicitudes.find({ where: { status: In(['recibida', 'en_proceso']) }, relations: { createdBy: true, store: true }, order: { createdAt: 'ASC' }, take: 200 });
        const peso = { urgente: 0, semana: 1, normal: 2 };
        return filas
            .sort((a, b) => peso[a.urgency] - peso[b.urgency])
            .map((s) => ({ ...this.vista(s), storeId: s.store.id, storeName: s.store.name, managed: s.store.managed, email: s.createdBy?.email ?? null }));
    }

    async responder(id: string, dto: ResponderSolicitudDto) {
        const s = UUID.test(id ?? '') ? await this.solicitudes.findOne({ where: { id }, relations: { createdBy: true, store: true } }) : null;
        if (!s) throw new NotFoundException('Solicitud no encontrada.');
        const cerraba = s.status !== 'terminada' && dto.status === 'terminada';
        s.status = dto.status;
        if (dto.response !== undefined) s.response = dto.response.trim() || null;
        s.closedAt = dto.status === 'terminada' || dto.status === 'cancelada' ? new Date() : null;
        await this.solicitudes.update({ id: s.id }, { status: s.status, response: s.response, closedAt: s.closedAt });
        if (cerraba) void this.avisarCierre(s);
        return this.vista(s);
    }
}
