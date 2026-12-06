import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, ManyToOne, Unique } from 'typeorm';
import { Product } from 'src/products/entities/product.entity';
import { MarketplaceConnection } from './marketplace-connection.entity';

/**
 * Links an internal product with the listing actually published on a
 * marketplace (e.g. Mercado Libre item MLA123456). This is the source
 * of truth for what is live on each channel and its sync state.
 */
@Entity('listing_links')
@Unique('UQ_listing_product_connection', ['product', 'connection'])
export class ListingLink {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    marketplace: string; // 'mercadolibre' | 'shopify' | 'amazon'

    // ID of the listing on the external platform (e.g. 'MLA123456')
    @Column()
    externalId: string;

    @Column({ nullable: true })
    permalink: string;

    @Column({ default: 'pending' })
    syncStatus: 'pending' | 'published' | 'paused' | 'error' | 'removed';

    /**
     * El usuario pausó esta publicación desde Synkro. Mientras esté en true no se envían stock ni precio al canal
     * (en Falabella la pausa es stock 0 y un envío normal la desharía) y las lecturas del canal no la dan por activa.
     */
    @Column({ default: false })
    pausedByUser: boolean;

    // Last stock/price values pushed to the marketplace
    @Column({ nullable: true })
    lastStockSynced: number;

    @Column('decimal', { precision: 10, scale: 2, nullable: true })
    lastPriceSynced: number;

    /** Promoción enviada al canal por última vez («precio|desde|hasta»); vacío si no se envió ninguna. */
    @Column({ type: 'varchar', length: 80, nullable: true })
    lastPromoSynced: string | null;

    /**
     * Nota de calidad de la ficha, de 0 a 100, tal como la califica el canal.
     *
     * Falabella la devuelve en `ContentScore`. Es la medida de optimización
     * que hasta ahora se llevaba a mano en una hoja de cálculo, y viene del
     * propio canal en vez de estimarse. Nula cuando el canal no la publica.
     */
    @Column('int', { nullable: true })
    qualityScore: number | null;

    /**
     * Lo que muestra el canal ahora mismo: precio regular y, si hay una
     * promoción vigente, el precio con descuento. Es el estado del canal,
     * no un dato nuestro: se vuelve a leer en cada importación.
     */
    @Column('decimal', { precision: 10, scale: 2, nullable: true })
    regularPrice: number | null;

    @Column('decimal', { precision: 10, scale: 2, nullable: true })
    salePrice: number | null;

    /**
     * Precio y descuento que la persona fijó SOLO para este canal. Vacíos: se usa el del producto.
     * No son lo que muestra el canal (eso es regularPrice/salePrice) sino lo que se le quiere enviar.
     */
    @Column('decimal', { precision: 10, scale: 2, nullable: true })
    priceOverride: number | null;

    @Column('decimal', { precision: 10, scale: 2, nullable: true })
    salePriceOverride: number | null;

    @Column({ type: 'date', nullable: true })
    saleStartOverride: string | null;

    @Column({ type: 'date', nullable: true })
    saleEndOverride: string | null;

    /** Imagen principal de esta publicación (cada variante tiene la suya). */
    @Column('text', { nullable: true })
    imageUrl: string | null;

    /** Nombre de la variante (talla, color...) y SKU del grupo al que pertenece. */
    @Column({ type: 'varchar', nullable: true })
    variation: string | null;

    @Column({ type: 'varchar', nullable: true })
    parentSku: string | null;

    /**
     * Variante de la publicación a la que corresponde este producto (Mercado
     * Libre maneja stock y precio por variante). Nulo si no tiene variantes.
     */
    @Column({ type: 'varchar', nullable: true })
    variationId: string | null;

    /** Direcciones públicas cuando la publicación se ve en varias tiendas (Intercorp: Plaza Vea, Oechsle, Promart). */
    @Column({ type: 'jsonb', nullable: true })
    publicLinks: { tienda: string; nombre: string; url: string }[] | null;

    @Column({ type: 'timestamptz', nullable: true })
    lastSyncedAt: Date;

    @Column('text', { nullable: true })
    lastError: string;

    @ManyToOne(() => Product, { onDelete: 'CASCADE' })
    product: Product;

    /**
     * Cuenta del canal en la que está publicado. Cuando se desconecta la
     * cuenta queda en nulo y al volver a conectarla se recupera, para no
     * perder el enlace con lo ya publicado.
     */
    @ManyToOne(() => MarketplaceConnection, { onDelete: 'SET NULL', nullable: true })
    connection: MarketplaceConnection | null;

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;
}
