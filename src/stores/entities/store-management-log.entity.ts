import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Store } from './store.entity';

export type AccionDeGestion = 'pasar_a_gestion' | 'quitar_de_gestion' | 'asignar_responsable' | 'quitar_responsable' | 'hacer_principal' | 'cambiar_dueno';

/** Quién cambió la gestión de una tienda y cuándo. */
@Entity('store_management_log')
export class StoreManagementLog {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Store, { onDelete: 'CASCADE', nullable: false })
    store: Store;

    @Column({ type: 'uuid', nullable: true })
    actorId: string | null;

    @Column({ type: 'varchar', length: 40 })
    action: AccionDeGestion;

    @Column({ type: 'uuid', nullable: true })
    targetUserId: string | null;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;
}
