import { Column, Entity, JoinColumn, OneToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { Store } from '../../stores/entities/store.entity';

/** De dónde sale solo el avance de un resultado clave. */
export const TIPOS_DE_FUENTE = ['ventas', 'pedidos', 'canales', 'productos'] as const;
export type TipoDeFuente = (typeof TIPOS_DE_FUENTE)[number];

export interface FuenteDeResultado {
    tipo: TipoDeFuente;
    /** Solo ventas y pedidos: de qué canales (vacío = todos). «web» agrupa WooCommerce y Shopify. */
    canales?: string[];
    /** Solo ventas y pedidos: desde qué día (AAAA-MM-DD, hora de Lima). Sin esto, desde el inicio del mes. */
    desde?: string;
}

/** Un resultado clave: dónde estamos y a dónde queremos llegar. Con `fuente`, «dónde estamos» se calcula en vivo. */
export interface ResultadoClave {
    title: string;
    current: number;
    target: number;
    /** «productos», «S/», «canales»… */
    unit?: string;
    fuente?: FuenteDeResultado;
}

/** Un objetivo escrito por el cliente que espera la aprobación de la agencia (o que ella devolvió con un comentario). */
export interface PropuestaDeObjetivo {
    title: string;
    dueDate: string | null;
    results: ResultadoClave[];
    proposedById: string | null;
    proposedByName: string | null;
    proposedAt: string;
    status: 'pendiente' | 'rechazada';
    comment: string | null;
}

/** El objetivo en curso de una tienda gestionada (uno por tienda). */
@Entity('strategy_objectives')
export class StrategyObjective {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @OneToOne(() => Store, { onDelete: 'CASCADE', nullable: false })
    @JoinColumn()
    store: Store;

    @Column({ type: 'varchar', length: 200 })
    title: string;

    @Column({ type: 'date', nullable: true })
    dueDate: string | null;

    @Column({ type: 'jsonb', default: [] })
    results: ResultadoClave[];

    @Column({ type: 'jsonb', nullable: true })
    proposal: PropuestaDeObjetivo | null;

    @UpdateDateColumn({ type: 'timestamptz' })
    updatedAt: Date;
}
