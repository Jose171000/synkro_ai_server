import { Column, Entity, JoinColumn, OneToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { Store } from '../../stores/entities/store.entity';

/** Un resultado clave que se anota a mano: dónde estamos y a dónde queremos llegar. */
export interface ResultadoClave {
    title: string;
    current: number;
    target: number;
    /** «productos», «S/», «canales»… */
    unit?: string;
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

    @UpdateDateColumn({ type: 'timestamptz' })
    updatedAt: Date;
}
