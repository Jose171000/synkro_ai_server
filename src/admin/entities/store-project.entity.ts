import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, ManyToOne, Index } from 'typeorm';
import { Store } from '../../stores/entities/store.entity';

const numero = { to: (v: any) => v, from: (v: any) => (v === null || v === undefined ? null : Number(v)) };

/** Un trabajo de pago único para un cliente (tienda): convive con su plan mensual, si lo tiene. */
@Entity('store_projects')
export class StoreProject {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Store, { nullable: false, onDelete: 'CASCADE' })
    @Index('IDX_store_projects_store')
    store: Store;

    @Column({ type: 'varchar', length: 120 })
    name: string;

    /** Monto pactado, con o sin IGV según `includesIgv`. */
    @Column('decimal', { precision: 12, scale: 2, transformer: numero })
    amount: number;

    @Column({ default: false })
    includesIgv: boolean;

    /** Porcentaje que se paga al inicio (100 = todo por adelantado). */
    @Column('decimal', { precision: 5, scale: 2, default: 100, transformer: numero })
    upfrontPercent: number;

    @Column({ type: 'varchar', length: 5, default: 'PEN' })
    currency: string;

    /** Fecha del primer pago: desde el día siguiente corren los días hábiles. */
    @Column({ type: 'date', nullable: true })
    startDate: string | null;

    @Column({ type: 'int', default: 45 })
    businessDays: number;

    /** Fecha límite escrita a mano; nula = se calcula. */
    @Column({ type: 'date', nullable: true })
    dueDate: string | null;

    @Column({ type: 'date', nullable: true })
    deliveredAt: string | null;

    @Column({ type: 'text', nullable: true })
    notes: string | null;

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;
}
