import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Store } from '../../stores/entities/store.entity';
import { User } from '../../users/entities/user.entity';

/** Un proyecto de una tienda gestionada: agrupa pendientes y su avance sale de ellos. */
@Entity('strategy_projects')
export class StrategyProject {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Store, { onDelete: 'CASCADE', nullable: false })
    store: Store;

    @Column({ type: 'varchar', length: 160 })
    name: string;

    @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
    owner: User | null;

    @Column({ type: 'date', nullable: true })
    startDate: string | null;

    @Column({ type: 'date', nullable: true })
    endDate: string | null;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;
}
