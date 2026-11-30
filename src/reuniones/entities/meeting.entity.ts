import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Store } from '../../stores/entities/store.entity';
import { User } from '../../users/entities/user.entity';

export const MOTIVOS_GESTIONADA = { seguimiento: 'Seguimiento', capacitacion: 'Capacitación', asesoria: 'Asesoría' } as const;
export const MOTIVOS_SOLO_SYNC = { capacitacion: 'Capacitación', asesoria: 'Asesoría', pasar_a_gestion: 'Pasar a gestión' } as const;

@Entity('strategy_meetings')
export class Meeting {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Store, { onDelete: 'CASCADE', nullable: false })
    store: Store;

    @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
    createdBy: User | null;

    @Column({ type: 'varchar', length: 30 })
    reason: string;

    @Column({ type: 'timestamptz' })
    startAt: Date;

    @Column({ type: 'timestamptz' })
    endAt: Date;

    @Column({ type: 'varchar', length: 200, nullable: true })
    eventId: string | null;

    /** El «abc-defg-hij» del enlace: con él se buscará la transcripción. */
    @Column({ type: 'varchar', length: 40, nullable: true })
    meetCode: string | null;

    @Column({ type: 'varchar', length: 300, nullable: true })
    meetUrl: string | null;

    /** Google aceptó encender la transcripción automática en esta sala. */
    @Column({ default: false })
    transcriptionOn: boolean;

    @Column({ type: 'varchar', length: 15, default: 'agendada' })
    status: 'agendada' | 'cancelada';

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;
}
