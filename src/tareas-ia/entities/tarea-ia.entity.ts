import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Store } from '../../stores/entities/store.entity';
import { User } from '../../users/entities/user.entity';
import type { AccionDeIa, ItemDeVistaPrevia, ParametrosDeTarea } from '../vista-previa';

export type EstadoDeTareaIa = 'propuesta' | 'por_aprobar' | 'aplicando' | 'aplicada' | 'descartada' | 'deshecha';

/** Lo que pasó con un producto al aplicar la tarea (o al deshacerla). */
export interface ResultadoDeItem {
    productId: string;
    sku: string;
    resultado: string;
    detalle?: string;
    /** Los ids de las solicitudes que quedaron pendientes en Revisión (para poder retirarlas al deshacer). */
    solicitudes?: string[];
}

/** Lo que el selector de productos pidió: dicho por la IA, comprobado por el servidor. */
export interface SelectorDeProductos {
    skus: string[];
    texto: string | null;
    categoria: string | null;
    sinStock: boolean;
    stockMaximo: number | null;
    todos: boolean;
}

/**
 * Una tarea que la IA propone sobre los productos de una tienda: se ve qué pasaría producto por producto, una persona con
 * permiso la aprueba y se aplica; queda el registro y se puede deshacer lo que no llegó a un canal.
 */
@Entity('strategy_ai_tasks')
export class TareaIa {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Store, { onDelete: 'CASCADE', nullable: false })
    store: Store;

    @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
    createdBy: User | null;

    /** Quien la aprobó y aplicó. */
    @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
    decidedBy: User | null;

    /** Lo que la persona escribió. */
    @Column({ type: 'text' })
    instruction: string;

    @Column({ type: 'varchar', length: 12 })
    action: AccionDeIa;

    /** El alcance dicho en una frase. */
    @Column({ type: 'text' })
    summary: string;

    @Column({ type: 'jsonb' })
    params: ParametrosDeTarea;

    @Column({ type: 'jsonb' })
    selector: SelectorDeProductos;

    @Column({ type: 'jsonb' })
    items: ItemDeVistaPrevia[];

    @Column({ type: 'varchar', length: 15, default: 'propuesta' })
    status: EstadoDeTareaIa;

    @Column({ type: 'jsonb', nullable: true })
    result: ResultadoDeItem[] | null;

    @Column({ type: 'jsonb', nullable: true })
    undoResult: ResultadoDeItem[] | null;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;

    @Column({ type: 'timestamptz', nullable: true })
    decidedAt: Date | null;

    @Column({ type: 'timestamptz', nullable: true })
    appliedAt: Date | null;

    @Column({ type: 'timestamptz', nullable: true })
    undoneAt: Date | null;
}
