import type { ContenidoDeCanal } from '../contenido-importado';
import { NormalizedOrder } from '../order-details';
import { EstadoDeVenta } from '../estado-de-venta';
import { CostosDeVenta } from '../costos-de-venta';

/**
 * Contrato común de los canales de tienda propia (WooCommerce, Shopify) y de Ripley.
 *
 * Cada canal sabe hablar con su API y traducir lo que recibe a estas formas;
 * la lógica de Synkro (importar por SKU, enlazar, mantener al día, descontar
 * stock, propagarlo a los demás canales) vive una sola vez en
 * EcommerceSyncService y no sabe nada de WooCommerce ni de Shopify.
 */

/** Canales de tienda propia que habla EcommerceSyncService. */
export type EcommerceChannel = 'woocommerce' | 'shopify' | 'ripley' | 'intercorp';

export const ECOMMERCE_CHANNELS: EcommerceChannel[] = ['woocommerce', 'shopify', 'ripley', 'intercorp'];

/** Credenciales ya descifradas de una cuenta. */
export interface ChannelAuth {
    /**
     * WooCommerce: dirección de la tienda, por ejemplo https://mitienda.com
     * Shopify: dominio de la tienda, por ejemplo mitienda.myshopify.com
     * Ripley: dirección de su instancia, por ejemplo ripleyperu-prod.mirakl.net
     * Intercorp: el correo con el que se entra al Seller Center.
     */
    site: string;
    /** WooCommerce: consumer key. Shopify: token de acceso de la Admin API. Ripley: la clave de API de la tienda. Intercorp: la contraseña. */
    token: string;
    /** WooCommerce: consumer secret. Shopify: no se usa. */
    secret?: string;
}

/**
 * Una fila por SKU: así usa Synkro las publicaciones (un producto = un SKU).
 * Un producto con variantes da una fila por cada variante que tenga SKU.
 * Misma forma que las filas de Mercado Libre.
 */
export interface ChannelListingRow {
    sku: string;
    /** Id del producto en el canal. */
    externalId: string;
    /** Id de la variante dentro del producto; null si no tiene variantes. */
    variationId: string | null;
    title: string;
    /** Descripción de la variante («Talla: M · Color: Rojo»). */
    variation: string | null;
    regularPrice: number | null;
    /** Precio con descuento vigente, si lo hay. */
    salePrice: number | null;
    stock: number;
    status: 'published' | 'paused' | 'pending' | 'error';
    permalink: string | null;
    imageUrl: string | null;
    images: string[];
    currency: string | null;
    /** Familia de variantes a la que pertenece, si el canal la informa (Ripley: la base del código de producto). */
    groupKey?: string | null;
    /** Código del producto en el catálogo del canal (Ripley: «PMP20001695273-5»), para pedirle sus fotos. */
    productSku?: string | null;
    /** Categoría del producto en el canal, si la oferta la trae (Ripley). */
    categoryCode?: string | null;
    categoryLabel?: string | null;
    /** Marca y descripción del producto en el canal, si la oferta las trae (Ripley). */
    brand?: string | null;
    productDescription?: string | null;
    /** Todo lo que el canal dice del producto, para completar la ficha (solo lo que esté vacío). */
    contenido?: ContenidoDeCanal;
    /** En una variación: en qué se distingue («Talla» → «M») y el SKU del producto al que pertenece, si tiene. */
    opciones?: Record<string, string>;
    parentSku?: string | null;
    /** Intercorp: el UPC del producto en el portal (su único código). `sku` lleva el SKU de Synkro al que corresponde. */
    upc?: string | null;
    /** Intercorp: la cuenta del vendedor («MAGNUSIMPORT») y las tiendas donde el producto está aprobado («plazavea», «oechsle»…). */
    cuenta?: string | null;
    tiendas?: string[];
}

export interface ChannelListingsResult {
    rows: ChannelListingRow[];
    /** Productos o variantes sin SKU: no se pueden enlazar. */
    sinSku: number;
    /** Productos leídos (cada uno puede dar varias filas). */
    productos: number;
    /** true si el catálogo era más grande de lo que se lee de una vez. */
    incompleto: boolean;
}

/** Una venta traducida al formato común. */
export interface ChannelOrder {
    /** Id de la venta en el canal (se usa para no registrarla dos veces). */
    externalId: string;
    /** Venta confirmada y pagada: solo estas mueven el stock. */
    paid: boolean;
    /** Estado tal como lo muestra el canal, en minúsculas. */
    channelStatus: string;
    /**
     * Estado común de la venta (pendiente, enviado, entregado, cancelado, devuelto), si el canal lo informa. Cuando viene, la venta
     * guarda su estado y los cambios de estado de una venta ya registrada se reflejan en cada consulta.
     */
    saleState?: EstadoDeVenta;
    /** El pedido se guarda aunque no esté pagado (para verlo en Ventas), sin stock ni avisos hasta que se confirme el pago. */
    registrarSinPago?: boolean;
    /** Envío y cupones de la venta, si el canal los informa. */
    costs?: CostosDeVenta;
    totalAmount: number;
    currency: string | null;
    orderDate: Date;
    /** Cliente, envío, pago y líneas (sku, título, cantidad, precio) en el formato de la lista de ventas. */
    normalized: NormalizedOrder;
}

export interface ChannelOrdersQuery {
    /** Ventas creadas desde esta fecha (historial). */
    createdFrom?: Date;
    /** Ventas creadas hasta esta fecha (historial). */
    createdTo?: Date;
    /** Ventas modificadas desde esta fecha (consulta periódica: también capta las que se pagan tarde). */
    updatedFrom?: Date;
    /** Tope de ventas a leer. */
    max: number;
}

export interface ChannelOrdersResult {
    orders: ChannelOrder[];
    incompleto: boolean;
}

/** Lo que un cliente de canal entrega a EcommerceSyncService. */
export interface ChannelClient {
    readonly channel: EcommerceChannel;

    /**
     * Comprueba las credenciales contra la API y devuelve cómo identificar la
     * cuenta. Lanza un error con un mensaje claro en español si no sirven.
     */
    verify(auth: ChannelAuth): Promise<{
        /** Identificador estable de la cuenta (dirección normalizada de la tienda). */
        accountId: string;
        /** Nombre para mostrar. */
        nickname: string;
        currency: string | null;
    }>;

    /** Todo el catálogo, ya como filas por SKU. Lee por páginas y se detiene en un tope. */
    listListings(auth: ChannelAuth): Promise<ChannelListingsResult>;

    /** Cambia el stock (y el precio, si se indica) de un producto o variante. */
    setInventory(
        auth: ChannelAuth,
        target: { externalId: string; variationId: string | null; /** SKU del producto en Synkro (Ripley identifica la oferta por SKU) */ sku?: string },
        /** Ripley manda un solo campo a la vez: un stock nulo conserva el que tiene el canal. */
        values: { stock: number | null; price?: number | null; /** Ripley: descuento nuevo (precio null lo quita), con fechas AAAA-MM-DD */ descuento?: { precio: number | null; desde?: string | null; hasta?: string | null } },
    ): Promise<void>;

    /** Ventas según el filtro, de la más reciente a la más antigua. */
    listOrders(auth: ChannelAuth, query: ChannelOrdersQuery): Promise<ChannelOrdersResult>;
}
