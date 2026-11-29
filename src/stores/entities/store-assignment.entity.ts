import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn, Unique } from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { Store } from './store.entity';

/**
 * Responsable de la agencia en una tienda gestionada. No es un miembro de la tienda: el cliente lo ve, pero no lo puede
 * cambiar ni quitar. Solo da acceso mientras la tienda está gestionada.
 */
@Entity('store_assignments')
@Unique('UQ_store_assignment', ['store', 'user'])
export class StoreAssignment {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Store, { onDelete: 'CASCADE', nullable: false })
    store: Store;

    @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
    user: User;

    /** De qué se ocupa: «Marketplaces», «Publicidad»… */
    @Column({ type: 'varchar', length: 60, nullable: true })
    area: string | null;

    /** El que asume por defecto lo operativo. Como mucho uno por tienda (índice único en la base). */
    @Column({ default: false })
    principal: boolean;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;
}
