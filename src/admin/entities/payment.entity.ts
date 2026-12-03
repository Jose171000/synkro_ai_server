import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, ManyToOne, Index } from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { Store } from '../../stores/entities/store.entity';

/**
 * A payment received from a client — one-time or an installment of a
 * recurring plan. This is the source for the finance dashboard (MRR,
 * monthly income) and, later, for issuing electronic invoices.
 */
@Entity('payments')
export class Payment {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    /** Nulo cuando la cuenta se eliminó: el pago se conserva para las finanzas. */
    @ManyToOne(() => User, { nullable: true })
    @Index()
    client: User | null;

    /** Tienda (cliente) a la que corresponde el pago, si se registró por tienda. */
    @ManyToOne(() => Store, { nullable: true, onDelete: 'SET NULL' })
    @Index()
    store: Store | null;

    /** El proyecto de pago único al que corresponde, si es de uno. */
    @Column({ type: 'uuid', nullable: true })
    projectId: string | null;

    @Column('decimal', { precision: 12, scale: 2 })
    amount: number;

    @Column({ type: 'varchar', length: 5, default: 'PEN' })
    currency: string;

    @Column({ type: 'varchar', length: 20 })
    type: 'unico' | 'recurrente';

    // Solo para recurrentes: mensual | trimestral | anual
    @Column({ type: 'varchar', length: 20, nullable: true })
    frequency: string;

    @Column()
    concept: string; // ej. "Retainer agencia julio", "Licencia Synkro App"

    @Column({ type: 'varchar', length: 30, nullable: true })
    method: string; // transferencia | yape | plin | tarjeta | efectivo

    @Column({ type: 'date' })
    paidAt: string;

    // Comprobante (fase SUNAT/OSE): correlativo o referencia externa
    @Column({ nullable: true })
    receiptRef: string;

    @Column({ nullable: true, type: 'text' })
    notes: string;

    @CreateDateColumn()
    createdAt: Date;
}
