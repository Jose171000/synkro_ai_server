import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Store } from '../../stores/entities/store.entity';
import { User } from '../../users/entities/user.entity';
import { StrategyProject } from './strategy-project.entity';

/** Un mensaje del tablón de un proyecto, o una respuesta a otro (parent). Lo ven la agencia y el cliente. */
@Entity('strategy_posts')
export class StrategyPost {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Store, { onDelete: 'CASCADE', nullable: false })
    store: Store;

    @ManyToOne(() => StrategyProject, { onDelete: 'CASCADE', nullable: false })
    project: StrategyProject;

    @ManyToOne(() => StrategyPost, { onDelete: 'CASCADE', nullable: true })
    parent: StrategyPost | null;

    @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
    author: User | null;

    /** De qué lado escribió: el equipo de Synkro o el cliente. */
    @Column({ type: 'varchar', length: 10 })
    side: 'synkro' | 'cliente';

    /** Solo el mensaje inicial lleva título. */
    @Column({ type: 'varchar', length: 160, nullable: true })
    title: string | null;

    @Column({ type: 'text' })
    body: string;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;
}
