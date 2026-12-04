import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Not, Repository } from 'typeorm';
import { Store } from '../stores/entities/store.entity';
import { StoreAssignment } from '../stores/entities/store-assignment.entity';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../users/user-role';
import { StrategyTask } from '../estrategia/entities/strategy-task.entity';
import { Meeting, MOTIVOS_GESTIONADA, MOTIVOS_SOLO_SYNC } from './entities/meeting.entity';
import { GoogleService } from './google.service';
import { DURACIONES, duracionValida, horarioDeAtencion, huecosLibres } from './horarios';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Tope de reuniones por venir de una tienda: un solo calendario atiende a todas. */
export const MAXIMO_POR_TIENDA = 3;
export const HUECO_TOMADO = 'Ese horario ya no está libre. Elige otro.';

export interface OpcionesDeReserva {
    /** Minutos de la reunión; si no es una de las permitidas, la de siempre. */
    minutos?: number;
    /** Alguien del equipo asignado a la tienda. */
    conQuien?: string;
    /** Una tarea visible de la tienda. */
    tareaId?: string;
    /** Lo que se quiere tratar, en palabras de quien reserva. */
    tema?: string;
}

const nombreDe = (u?: { name?: string; lastName?: string } | null) => (u ? `${u.name ?? ''} ${u.lastName ?? ''}`.trim() : null);
const motivoDe = (m: string) => (MOTIVOS_GESTIONADA as Record<string, string>)[m] ?? (MOTIVOS_SOLO_SYNC as Record<string, string>)[m] ?? m;

@Injectable()
export class ReunionesService {
    constructor(
        @InjectRepository(Meeting) private readonly reuniones: Repository<Meeting>,
        @InjectRepository(Store) private readonly stores: Repository<Store>,
        @InjectRepository(StoreAssignment) private readonly asignaciones: Repository<StoreAssignment>,
        @InjectRepository(User) private readonly users: Repository<User>,
        @InjectRepository(StrategyTask) private readonly tareas: Repository<StrategyTask>,
        private readonly google: GoogleService,
    ) { }

    private vista(m: Meeting, tarea: string | null = null) {
        return {
            id: m.id,
            reason: m.reason,
            reasonLabel: motivoDe(m.reason),
            startAt: m.startAt,
            endAt: m.endAt,
            meetUrl: m.meetUrl,
            status: m.status,
            createdBy: nombreDe(m.createdBy),
            transcriptionOn: m.transcriptionOn,
            minutes: Math.round((m.endAt.getTime() - m.startAt.getTime()) / 60000),
            withName: nombreDe(m.withUser),
            taskId: m.taskId,
            taskTitle: tarea,
            topic: m.topic,
        };
    }

    /** El equipo de Synkro asignado a la tienda: con quién se puede pedir la reunión. */
    private async equipo(storeId: string) {
        const filas = await this.asignaciones.find({ where: { store: { id: storeId } }, relations: { user: true } });
        return filas.sort((a, b) => Number(b.principal) - Number(a.principal)).map((a) => ({ id: a.user.id, name: nombreDe(a.user) || a.user.email, principal: a.principal }));
    }

    /** Las tareas que el cliente ve, para relacionarlas con una reunión. */
    private async tareasDe(storeId: string) {
        const filas = await this.tareas.find({ where: { store: { id: storeId }, visibleToClient: true }, select: { id: true, title: true, status: true, createdAt: true }, order: { createdAt: 'DESC' }, take: 100 });
        return filas.filter((t) => t.status !== 'listo').map((t) => ({ id: t.id, title: t.title }));
    }

    private async tienda(storeId: string): Promise<Store> {
        const store = await this.stores.findOne({ where: { id: storeId } });
        if (!store) throw new NotFoundException('Tienda no encontrada.');
        return store;
    }

    /** Las reuniones por venir de la tienda, y si ahora mismo se puede reservar. */
    async listar(storeId: string) {
        const store = await this.tienda(storeId);
        const filas = await this.reuniones.find({
            // Una reunión que se tuvo antes de hora y ya tiene resumen pasa a «realizadas».
            where: { store: { id: storeId }, status: 'agendada', endAt: MoreThan(new Date()), transcriptStatus: Not('lista') },
            relations: { createdBy: true, withUser: true },
            order: { startAt: 'ASC' },
        });
        const titulos = new Map((await this.tareasDe(storeId)).map((t) => [t.id, t.title]));
        return {
            disponible: await this.google.disponible(),
            motivos: store.managed ? MOTIVOS_GESTIONADA : MOTIVOS_SOLO_SYNC,
            duracion: horarioDeAtencion().minutos,
            duraciones: DURACIONES,
            equipo: await this.equipo(storeId),
            tareas: [...titulos].map(([id, title]) => ({ id, title })),
            reuniones: filas.map((m) => this.vista(m, m.taskId ? titulos.get(m.taskId) ?? null : null)),
        };
    }

    /** Huecos libres: el horario de atención menos lo ocupado en el calendario de la agencia y lo ya reservado aquí. */
    async horarios(ahora = new Date(), minutos?: number): Promise<Date[]> {
        const horario = horarioDeAtencion();
        const hasta = new Date(ahora.getTime() + (horario.horizonte + 1) * 24 * 3600 * 1000);
        const [calendario, propias] = await Promise.all([
            this.google.ocupados(ahora, hasta),
            this.reuniones.find({ where: { status: 'agendada', endAt: MoreThan(ahora) } }),
        ]);
        return huecosLibres(horario, [...calendario, ...propias.map((m) => ({ start: m.startAt, end: m.endAt }))], ahora, duracionValida(minutos, horario.minutos));
    }

    async reservar(userId: string, storeId: string, inicioIso: string, reason: string, opciones: OpcionesDeReserva = {}) {
        const store = await this.tienda(storeId);
        const motivos: Record<string, string> = store.managed ? MOTIVOS_GESTIONADA : MOTIVOS_SOLO_SYNC;
        if (!motivos[reason]) throw new BadRequestException('Ese motivo no está disponible para esta tienda.');
        if ((await this.reuniones.count({ where: { store: { id: storeId }, status: 'agendada', endAt: MoreThan(new Date()) } })) >= MAXIMO_POR_TIENDA) {
            throw new BadRequestException(`Ya tienes ${MAXIMO_POR_TIENDA} reuniones por venir. Cancela una para reservar otra.`);
        }
        const minutos = duracionValida(opciones.minutos, horarioDeAtencion().minutos);
        let conQuien: User | null = null;
        if (opciones.conQuien) {
            const asignado = (await this.equipo(storeId)).find((e) => e.id === opciones.conQuien);
            if (!asignado) throw new BadRequestException('Esa persona no atiende esta tienda.');
            conQuien = await this.users.findOne({ where: { id: asignado.id }, select: { id: true, name: true, lastName: true, email: true } });
        }
        let tarea: { id: string; title: string } | null = null;
        if (opciones.tareaId) {
            tarea = (await this.tareasDe(storeId)).find((t) => t.id === opciones.tareaId) ?? null;
            if (!tarea) throw new BadRequestException('Esa tarea no está disponible en esta tienda.');
        }
        const tema = opciones.tema?.trim().slice(0, 300) || null;
        const inicio = new Date(inicioIso);
        // Solo se aceptan huecos que de verdad se están ofreciendo ahora, para esa duración.
        if (!(await this.horarios(new Date(), minutos)).some((h) => h.getTime() === inicio.getTime())) throw new BadRequestException(HUECO_TOMADO);
        const fin = new Date(inicio.getTime() + minutos * 60 * 1000);

        // La fila se guarda primero: la base impide que dos personas tomen la misma hora.
        let reunion: Meeting;
        try {
            reunion = await this.reuniones.save(this.reuniones.create({
                store: { id: storeId } as Store, createdBy: { id: userId } as User, reason, startAt: inicio, endAt: fin, status: 'agendada',
                withUser: conQuien ? ({ id: conQuien.id } as User) : null, taskId: tarea?.id ?? null, topic: tema,
                eventId: null, meetCode: null, meetUrl: null, transcriptionOn: false,
            }));
        } catch (e: any) {
            if (e?.code === '23505' || /UQ_strategy_meetings_slot/.test(e?.message ?? '')) throw new BadRequestException(HUECO_TOMADO);
            throw e;
        }

        try {
            const [quien, principal] = await Promise.all([
                this.users.findOne({ where: { id: userId }, select: { id: true, name: true, lastName: true, email: true } }),
                this.asignaciones.findOne({ where: { store: { id: storeId }, principal: true }, relations: { user: true } }),
            ]);
            const invitados = [...new Set([quien?.email, conQuien?.email ?? (store.managed ? principal?.user.email : undefined)].filter((c): c is string => !!c))];
            const detalle = [tarea ? `Tarea relacionada: ${tarea.title}` : '', tema ? `Quiere tratar: ${tema}` : '', conQuien ? `Pidió reunirse con ${nombreDe(conQuien)}` : ''].filter(Boolean);
            const evento = await this.google.crearEvento({
                titulo: `${motivos[reason]} · ${store.name}`,
                descripcion: `Reunión reservada en Synkro AI por ${nombreDe(quien)}. La reunión se transcribe automáticamente y el resumen queda en la plataforma.${detalle.length ? `\n\n${detalle.join('\n')}` : ''}`,
                inicio,
                fin,
                invitados,
            });
            const transcriptionOn = evento.meetCode ? await this.google.prepararSala(evento.meetCode) : false;
            await this.reuniones.update({ id: reunion.id }, { eventId: evento.eventId, meetCode: evento.meetCode, meetUrl: evento.meetUrl, transcriptionOn });
        } catch (e) {
            // Sin evento en Google no hay reunión: se libera la hora.
            await this.reuniones.delete({ id: reunion.id });
            throw e;
        }
        return this.vista((await this.reuniones.findOne({ where: { id: reunion.id }, relations: { createdBy: true, withUser: true } }))!, tarea?.title ?? null);
    }

    private async puedeCancelar(userId: string, storeId: string, m: Meeting): Promise<boolean> {
        if (m.createdBy?.id === userId) return true;
        const user = await this.users.findOne({ where: { id: userId }, select: { id: true, role: true } });
        if (user?.role === UserRole.ADMIN) return true;
        return this.asignaciones.exist({ where: { store: { id: storeId }, user: { id: userId } } });
    }

    /** La cancela quien la reservó o la agencia. */
    async cancelar(userId: string, storeId: string, id: string) {
        const m = UUID.test(id ?? '') ? await this.reuniones.findOne({ where: { id, store: { id: storeId }, status: 'agendada' }, relations: { createdBy: true } }) : null;
        if (!m) throw new NotFoundException('Reunión no encontrada.');
        if (!(await this.puedeCancelar(userId, storeId, m))) throw new ForbiddenException('Solo quien la reservó o el equipo de Synkro puede cancelarla.');
        if (m.eventId) await this.google.borrarEvento(m.eventId);
        await this.reuniones.update({ id: m.id }, { status: 'cancelada' });
        return { cancelled: true };
    }
}
