import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Store } from '../../stores/entities/store.entity';
import { User } from '../../users/entities/user.entity';
import { StrategyTask } from './strategy-task.entity';

/** Lo que puede pedir una tienda gestionada: trabajo para el equipo. */
export const TIPOS_GESTIONADA = {
    contenido: 'Contenido semanal o redes',
    crear_productos: 'Crear productos en web o marketplaces',
    precios_promociones: 'Actualizar precios o promociones',
    prender_apagar: 'Prender o apagar productos',
    otra: 'Otra solicitud operativa',
} as const;

/** Lo que puede pedir una tienda de solo sincronización: ayuda con la aplicación o pasar a gestión. */
export const TIPOS_SOLO_SYNC = {
    ayuda_app: 'Ayuda con la aplicación',
    capacitacion: 'Capacitación',
    asesoria: 'Asesoría',
    cambiar_plan: 'Quiero pasar a gestión',
    otra: 'Otra consulta',
} as const;

export const URGENCIAS = ['normal', 'semana', 'urgente'] as const;
export type Urgencia = typeof URGENCIAS[number];
export const ESTADOS_DE_SOLICITUD = ['recibida', 'en_proceso', 'terminada', 'cancelada'] as const;
export type EstadoDeSolicitud = typeof ESTADOS_DE_SOLICITUD[number];

@Entity('strategy_requests')
export class StrategyRequest {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Store, { onDelete: 'CASCADE', nullable: false })
    store: Store;

    @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
    createdBy: User | null;

    @Column({ type: 'varchar', length: 30 })
    type: string;

    @Column({ type: 'varchar', length: 160 })
    title: string;

    @Column({ type: 'text' })
    description: string;

    @Column({ type: 'varchar', length: 10, default: 'normal' })
    urgency: Urgencia;

    @Column({ type: 'varchar', length: 15, default: 'recibida' })
    status: EstadoDeSolicitud;

    /** Los datos por tipo (producto, precio, canales, fotos…) de una tienda gestionada; los mismos del formulario y del chat. */
    @Column({ type: 'jsonb', nullable: true })
    data: Record<string, unknown> | null;

    /** Lo que contesta el equipo al cerrar. */
    @Column({ type: 'text', nullable: true })
    response: string | null;

    /** En tiendas gestionadas, el pendiente que nace de la solicitud. */
    @ManyToOne(() => StrategyTask, { onDelete: 'SET NULL', nullable: true })
    task: StrategyTask | null;

    @Column({ type: 'timestamptz', nullable: true })
    closedAt: Date | null;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;
}
