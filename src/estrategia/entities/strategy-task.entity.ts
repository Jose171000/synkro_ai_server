import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { Store } from '../../stores/entities/store.entity';
import { User } from '../../users/entities/user.entity';
import { StrategyProject } from './strategy-project.entity';
import { Meeting } from '../../reuniones/entities/meeting.entity';

export const ESTADOS_DE_TAREA = ['por_hacer', 'en_curso', 'revision_cliente', 'listo'] as const;
export type EstadoDeTarea = typeof ESTADOS_DE_TAREA[number];
/** De quién es el pendiente: del equipo de la agencia o del cliente. */
export const LADOS = ['synkro', 'cliente'] as const;
export type LadoDeTarea = typeof LADOS[number];
export const EJECUTORES = ['persona', 'ia'] as const;
export type Ejecutor = typeof EJECUTORES[number];
export type OrigenDeTarea = 'manual' | 'reunion' | 'solicitud' | 'cliente';

/** Un pendiente de una tienda gestionada. */
@Entity('strategy_tasks')
export class StrategyTask {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Store, { onDelete: 'CASCADE', nullable: false })
    store: Store;

    @ManyToOne(() => StrategyProject, { onDelete: 'SET NULL', nullable: true })
    project: StrategyProject | null;

    /** La reunión de la que salió, si salió de una. */
    @ManyToOne(() => Meeting, { onDelete: 'SET NULL', nullable: true })
    meeting: Meeting | null;

    /** Lo que se dijo en la reunión, para comprobarlo. */
    @Column({ type: 'text', nullable: true })
    quote: string | null;

    @Column({ type: 'varchar', length: 160 })
    title: string;

    /** Lo ve el cliente. */
    @Column({ type: 'text', nullable: true })
    description: string | null;

    /** Solo la ve la agencia. */
    @Column({ type: 'text', nullable: true })
    internalNote: string | null;

    @Column({ type: 'varchar', length: 20, default: 'por_hacer' })
    status: EstadoDeTarea;

    @Column({ type: 'varchar', length: 10, default: 'synkro' })
    side: LadoDeTarea;

    /** Sin persona asignada: en el lado de la agencia es «Synkro» (la cola del equipo). */
    @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
    assignee: User | null;

    @Column({ type: 'varchar', length: 10, default: 'persona' })
    executor: Ejecutor;

    @Column({ type: 'varchar', length: 10, default: 'manual' })
    origin: OrigenDeTarea;

    @Column({ type: 'date', nullable: true })
    dueDate: string | null;

    @Column({ default: true })
    visibleToClient: boolean;

    /** No quedó claro de quién es: alguien tiene que confirmarlo. */
    @Column({ default: false })
    needsConfirmation: boolean;

    /** Lo último que dijo quien revisó. */
    @Column({ type: 'text', nullable: true })
    reviewComment: string | null;

    @Column({ type: 'uuid', nullable: true })
    reviewedById: string | null;

    @Column({ type: 'timestamptz', nullable: true })
    reviewedAt: Date | null;

    @Column({ type: 'timestamptz', nullable: true })
    completedAt: Date | null;

    @Column({ type: 'uuid', nullable: true })
    createdById: string | null;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;

    @UpdateDateColumn({ type: 'timestamptz' })
    updatedAt: Date;
}
