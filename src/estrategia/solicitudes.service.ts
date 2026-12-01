import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, Repository } from 'typeorm';
import { MailService } from '../mail/mail.service';
import { Store } from '../stores/entities/store.entity';
import { StoreAssignment } from '../stores/entities/store-assignment.entity';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../users/user-role';
import { CAMPOS_POR_TIPO, CANALES_DE_SOLICITUD, camposQueFaltan, describirDatos, fotosValidas, limpiarDatos, tieneEsquema, tituloDe } from './campos-de-solicitud';
import { ChatDeSolicitudDto, CrearSolicitudDto, ResponderSolicitudDto } from './dto/solicitud.dto';
import { SolicitudIa } from './solicitud-ia';
import { StrategyRequest, TIPOS_GESTIONADA, TIPOS_SOLO_SYNC } from './entities/strategy-request.entity';
import { StrategyProject } from './entities/strategy-project.entity';
import { StrategyTask } from './entities/strategy-task.entity';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Tope por tienda y día: cada solicitud manda correos al equipo. */
export const MAXIMO_POR_DIA = 20;
/** Tope de turnos de chat con la IA por persona y hora. */
export const MAXIMO_DE_TURNOS_POR_HORA = 40;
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
        @InjectRepository(StrategyProject) private readonly proyectos: Repository<StrategyProject>,
        private readonly mail: MailService,
        // Sin la IA no hay chat, pero el formulario sigue funcionando (y las pruebas arman el servicio sin ella).
        @Optional() private readonly ia?: SolicitudIa,
    ) { }

    /** Los turnos de chat de cada persona en la última hora: cada uno es una llamada a la IA. */
    private readonly turnos = new Map<string, number[]>();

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
            data: s.data ?? null,
            urgency: s.urgency,
            status: s.status,
            response: s.response,
            createdBy: nombreDe(s.createdBy),
            createdAt: s.createdAt,
            closedAt: s.closedAt,
            // El pendiente que nació de la solicitud y en qué proyecto está (si cargó la relación).
            task: s.task ? { id: s.task.id, projectId: s.task.project?.id ?? null, projectName: s.task.project?.name ?? null } : null,
        };
    }

    async listar(storeId: string) {
        const store = await this.tienda(storeId);
        const filas = await this.solicitudes.find({ where: { store: { id: storeId } }, relations: { createdBy: true, task: { project: true } }, order: { createdAt: 'DESC' }, take: 100 });
        return {
            managed: store.managed,
            tipos: store.managed ? TIPOS_GESTIONADA : TIPOS_SOLO_SYNC,
            // Los campos de cada tipo: el formulario los dibuja y el chat los llena.
            esquemas: store.managed ? Object.fromEntries(Object.keys(TIPOS_GESTIONADA).map((t) => [t, CAMPOS_POR_TIPO[t]])) : {},
            canales: CANALES_DE_SOLICITUD,
            solicitudes: filas.map((s) => this.vista(s)),
        };
    }

    /**
     * La agencia pasa el pendiente de una solicitud a un proyecto de la tienda (nace sin proyecto). Es el mismo pendiente: avanza con el
     * proyecto y al quedar listo cierra la solicitud como siempre.
     */
    async convertir(userId: string, storeId: string, id: string, projectId: string) {
        const store = await this.tienda(storeId);
        if (!store.managed) throw new BadRequestException('Esta tienda no está en gestión: no tiene proyectos.');
        const admin = (await this.users.findOne({ where: { id: userId }, select: { id: true, role: true } }))?.role === UserRole.ADMIN;
        if (!admin && !(await this.asignaciones.exist({ where: { store: { id: storeId }, user: { id: userId } } }))) throw new ForbiddenException('Solo el equipo de Synkro puede pasar una solicitud a un proyecto.');
        const s = UUID.test(id ?? '') ? await this.solicitudes.findOne({ where: { id, store: { id: storeId } }, relations: { createdBy: true, task: { project: true } } }) : null;
        if (!s) throw new NotFoundException('Solicitud no encontrada.');
        if (!s.task) throw new BadRequestException('Esta solicitud no tiene un pendiente que pasar al proyecto.');
        const proyecto = UUID.test(projectId ?? '') ? await this.proyectos.findOne({ where: { id: projectId, store: { id: storeId } } }) : null;
        if (!proyecto) throw new BadRequestException('Ese proyecto no es de esta tienda.');
        await this.tareas.update({ id: s.task.id }, { project: { id: proyecto.id } as StrategyProject });
        s.task.project = proyecto;
        return this.vista(s);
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
        // Con los campos del tipo (formulario o chat) el título y el detalle se arman solos; sin ellos, se piden como siempre.
        let datos: Record<string, unknown> | null = null;
        let title = (dto.title ?? '').trim();
        let description = (dto.description ?? '').trim();
        if (store.managed && tieneEsquema(dto.type) && dto.data) {
            datos = limpiarDatos(dto.type, dto.data);
            if (!Object.keys(datos).length) throw new BadRequestException('Cuéntanos qué necesitas.');
            title = title || tituloDe(dto.type, datos, tipos[dto.type]);
            description = [description, describirDatos(dto.type, datos)].filter(Boolean).join('\n\n');
        }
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
            data: datos,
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

    /**
     * Un turno del chat: la IA lee lo que la persona cuenta, detecta el tipo y llena los campos. No guarda nada: la persona envía la
     * solicitud cuando quiere (incluso incompleta, y el equipo le pide lo que falte).
     */
    async chat(userId: string, storeId: string, dto: ChatDeSolicitudDto) {
        const store = await this.tienda(storeId);
        if (!store.managed) throw new BadRequestException('El chat es para tiendas en gestión.');
        if (!this.ia) throw new BadRequestException('El chat no está disponible en este momento.');
        const mensajes = dto.mensajes.map((m) => ({ rol: m.rol, texto: m.texto.trim() })).filter((m) => m.texto);
        if (!mensajes.length || mensajes[mensajes.length - 1].rol !== 'usuario') throw new BadRequestException('Escribe lo que necesitas.');

        const hace = Date.now() - 3600 * 1000;
        const recientes = (this.turnos.get(userId) ?? []).filter((t) => t > hace);
        if (recientes.length >= MAXIMO_DE_TURNOS_POR_HORA) throw new BadRequestException('Hiciste muchas preguntas seguidas. Envía la solicitud tal como está o vuelve a intentarlo en un rato.');
        this.turnos.set(userId, [...recientes, Date.now()]);

        const tipoAntes = dto.tipo && tieneEsquema(dto.tipo) && dto.tipo in TIPOS_GESTIONADA ? dto.tipo : null;
        // Las fotos pueden llegar antes de que se sepa el tipo: se guardan y se usan en cuanto el tipo las pida.
        const fotosSubidas = fotosValidas(dto.datos?.fotos);
        const antes = { tipo: tipoAntes, datos: { ...(tipoAntes ? limpiarDatos(tipoAntes, dto.datos) : {}), ...(fotosSubidas ? { fotos: fotosSubidas } : {}) } };
        const fotos = ((antes.datos.fotos as string[] | undefined) ?? []).length;
        let r;
        try {
            r = await this.ia.conversar(mensajes, antes, { userId, fotos, faltan: tipoAntes ? camposQueFaltan(tipoAntes, antes.datos).map((c) => c.etiqueta) : [] });
        } catch (e: any) {
            this.logger.error(`El chat de solicitudes falló: ${e?.message}`);
            throw new BadRequestException('No pude entenderte esta vez. Intenta de nuevo o usa el formulario.');
        }
        const faltan = r.tipo ? camposQueFaltan(r.tipo, r.datos).map((c) => c.clave) : [];
        return { respuesta: r.respuesta, tipo: r.tipo, tipoEtiqueta: r.tipo ? (TIPOS_GESTIONADA as Record<string, string>)[r.tipo] : null, datos: r.datos, faltan, listo: !!r.tipo && faltan.length === 0 };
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
