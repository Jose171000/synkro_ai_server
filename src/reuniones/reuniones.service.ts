import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Not, Repository } from 'typeorm';
import { Store } from '../stores/entities/store.entity';
import { StoreAssignment } from '../stores/entities/store-assignment.entity';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../users/user-role';
import { Meeting, MOTIVOS_GESTIONADA, MOTIVOS_SOLO_SYNC } from './entities/meeting.entity';
import { GoogleService } from './google.service';
import { horarioDeAtencion, huecosLibres } from './horarios';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Tope de reuniones por venir de una tienda: un solo calendario atiende a todas. */
export const MAXIMO_POR_TIENDA = 3;
export const HUECO_TOMADO = 'Ese horario ya no está libre. Elige otro.';

const nombreDe = (u?: { name?: string; lastName?: string } | null) => (u ? `${u.name ?? ''} ${u.lastName ?? ''}`.trim() : null);
const motivoDe = (m: string) => (MOTIVOS_GESTIONADA as Record<string, string>)[m] ?? (MOTIVOS_SOLO_SYNC as Record<string, string>)[m] ?? m;

@Injectable()
export class ReunionesService {
    constructor(
        @InjectRepository(Meeting) private readonly reuniones: Repository<Meeting>,
        @InjectRepository(Store) private readonly stores: Repository<Store>,
        @InjectRepository(StoreAssignment) private readonly asignaciones: Repository<StoreAssignment>,
        @InjectRepository(User) private readonly users: Repository<User>,
        private readonly google: GoogleService,
    ) { }

    private vista(m: Meeting) {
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
        };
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
            relations: { createdBy: true },
            order: { startAt: 'ASC' },
        });
        return {
            disponible: await this.google.disponible(),
            motivos: store.managed ? MOTIVOS_GESTIONADA : MOTIVOS_SOLO_SYNC,
            duracion: horarioDeAtencion().minutos,
            reuniones: filas.map((m) => this.vista(m)),
        };
    }

    /** Huecos libres: el horario de atención menos lo ocupado en el calendario de la agencia y lo ya reservado aquí. */
    async horarios(ahora = new Date()): Promise<Date[]> {
        const horario = horarioDeAtencion();
        const hasta = new Date(ahora.getTime() + (horario.horizonte + 1) * 24 * 3600 * 1000);
        const [calendario, propias] = await Promise.all([
            this.google.ocupados(ahora, hasta),
            this.reuniones.find({ where: { status: 'agendada', endAt: MoreThan(ahora) } }),
        ]);
        return huecosLibres(horario, [...calendario, ...propias.map((m) => ({ start: m.startAt, end: m.endAt }))], ahora);
    }

    async reservar(userId: string, storeId: string, inicioIso: string, reason: string) {
        const store = await this.tienda(storeId);
        const motivos: Record<string, string> = store.managed ? MOTIVOS_GESTIONADA : MOTIVOS_SOLO_SYNC;
        if (!motivos[reason]) throw new BadRequestException('Ese motivo no está disponible para esta tienda.');
        if ((await this.reuniones.count({ where: { store: { id: storeId }, status: 'agendada', endAt: MoreThan(new Date()) } })) >= MAXIMO_POR_TIENDA) {
            throw new BadRequestException(`Ya tienes ${MAXIMO_POR_TIENDA} reuniones por venir. Cancela una para reservar otra.`);
        }
        const inicio = new Date(inicioIso);
        // Solo se aceptan huecos que de verdad se están ofreciendo ahora.
        if (!(await this.horarios()).some((h) => h.getTime() === inicio.getTime())) throw new BadRequestException(HUECO_TOMADO);
        const fin = new Date(inicio.getTime() + horarioDeAtencion().minutos * 60 * 1000);

        // La fila se guarda primero: la base impide que dos personas tomen la misma hora.
        let reunion: Meeting;
        try {
            reunion = await this.reuniones.save(this.reuniones.create({
                store: { id: storeId } as Store, createdBy: { id: userId } as User, reason, startAt: inicio, endAt: fin, status: 'agendada',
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
            const invitados = [...new Set([quien?.email, store.managed ? principal?.user.email : undefined].filter((c): c is string => !!c))];
            const evento = await this.google.crearEvento({
                titulo: `${motivos[reason]} · ${store.name}`,
                descripcion: `Reunión reservada en Synkro AI por ${nombreDe(quien)}. La reunión se transcribe automáticamente y el resumen queda en la plataforma.`,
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
        return this.vista((await this.reuniones.findOne({ where: { id: reunion.id }, relations: { createdBy: true } }))!);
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
