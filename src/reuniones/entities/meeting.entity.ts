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

    /** Con quién del equipo de Synkro quiso reunirse quien reservó. */
    @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
    withUser: User | null;

    /** La tarea del tablero sobre la que se quiere hablar. */
    @Column({ type: 'uuid', nullable: true })
    taskId: string | null;

    /** Lo que quien reservó quiere tratar, en sus palabras. */
    @Column({ type: 'varchar', length: 300, nullable: true })
    topic: string | null;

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

    /** En qué va la transcripción de esta reunión. */
    @Column({ type: 'varchar', length: 20, default: 'pendiente' })
    transcriptStatus: 'pendiente' | 'procesando' | 'lista' | 'sin_transcripcion' | 'sin_resumen';

    /** Lo dicho en la reunión, con hora y nombre. La ve el cliente. */
    @Column({ type: 'text', nullable: true })
    transcript: string | null;

    @Column({ type: 'text', nullable: true })
    summary: string | null;

    @Column({ type: 'jsonb', default: [] })
    keyPoints: string[];

    @Column({ type: 'int', default: 0 })
    attempts: number;

    @Column({ type: 'timestamptz', nullable: true })
    lastAttemptAt: Date | null;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;
}
