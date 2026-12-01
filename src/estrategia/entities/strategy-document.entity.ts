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

    /** El enlace, si el documento es un enlace; vacío si es un archivo guardado aquí. */
    @Column({ type: 'varchar', length: 500, nullable: true })
    url: string | null;

    /** Si es un archivo: cómo se llama, de qué tipo es y cuánto pesa. El contenido no se carga en los listados. */
    @Column({ type: 'varchar', length: 200, nullable: true })
    fileName: string | null;

    @Column({ type: 'varchar', length: 100, nullable: true })
    mimeType: string | null;

    @Column({ type: 'int', nullable: true })
    size: number | null;

    @Column({ type: 'bytea', nullable: true, select: false })
    content: Buffer | null;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;
}
