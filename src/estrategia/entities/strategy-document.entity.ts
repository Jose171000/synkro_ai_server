import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Store } from '../../stores/entities/store.entity';
import { User } from '../../users/entities/user.entity';
import { StrategyProject } from './strategy-project.entity';

/** Un documento de un proyecto: un enlace (Drive, Docs, una hoja…) con su nombre. */
@Entity('strategy_documents')
export class StrategyDocument {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Store, { onDelete: 'CASCADE', nullable: false })
    store: Store;

    @ManyToOne(() => StrategyProject, { onDelete: 'CASCADE', nullable: false })
    project: StrategyProject;

    @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
    addedBy: User | null;

    @Column({ type: 'varchar', length: 10 })
    side: 'synkro' | 'cliente';

    @Column({ type: 'varchar', length: 160 })
    title: string;

    @Column({ type: 'varchar', length: 500 })
    url: string;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;
}
