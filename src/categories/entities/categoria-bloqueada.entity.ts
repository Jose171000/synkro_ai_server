import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';

/** Una categoría de Falabella que la cuenta de UNA tienda no puede usar. Las demás tiendas la siguen usando. */
@Entity('falabella_blocked_categories')
@Unique('UQ_falabella_blocked_store_category', ['storeId', 'categoryId'])
export class CategoriaBloqueada {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column({ type: 'uuid' })
    storeId: string;

    @Column({ type: 'varchar', length: 40 })
    categoryId: string;

    @Column({ type: 'varchar', length: 400, nullable: true })
    path: string | null;

    /** Lo que respondió Falabella, o la nota de quien la bloqueó a mano. */
    @Column({ type: 'varchar', length: 500, nullable: true })
    reason: string | null;

    /** SKU del producto con el que se descubrió; nulo si se bloqueó a mano. */
    @Column({ type: 'varchar', length: 120, nullable: true })
    sku: string | null;

    @Column({ type: 'uuid', nullable: true })
    createdBy: string | null;

    /** Falabella la rechazó pero la tienda ya publica en ella: no bloquea nada hasta que el superadmin decida. */
    @Column({ type: 'boolean', default: false })
    pendiente: boolean;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;
}
