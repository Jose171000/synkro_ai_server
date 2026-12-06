import { EstadoDeVenta } from '../estado-de-venta';
import { CostosDeVenta } from '../costos-de-venta';
import { fechaFalabella, NormalizedOrder, OrderLine } from '../order-details';
import { ChannelListingRow, ChannelOrder } from '../channels/channel-types';
import { ContenidoDeCanal } from '../contenido-importado';
import { medidasDe } from '../medidas-de-canal';

/**
 * Intercorp Retail Seller Center (Plaza Vea, Oechsle, Promart, Real Plaza, InkaFarma) no tiene API para vendedores: Synkro usa las
 * mismas llamadas que su portal (sellercenter.intercorpretail.pe). Ver docs/intercorp-integracion.md.
 * Todo lo de este archivo es lógica pura (sin red), para poder probarla.
 */

const texto = (v: unknown): string | null => {
    if (v === undefined || v === null) return null;
    const s = String(v).trim();
    return s ? s : null;
};
const numero = (v: unknown): number | null => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};
const r2 = (n: number) => Math.round(n * 100) / 100;
const unir = (...partes: unknown[]): string | null => partes.map(texto).filter(Boolean).join(' ').trim() || null;

/** El correo con el que se entra al portal: es lo que identifica la cuenta al iniciar sesión. */
export function normalizarCorreoDeIntercorp(entrada: unknown): string {
    const correo = String(entrada ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo) || correo.length > 200) return '';
    return correo;
}

/** Nombres de las tiendas de Intercorp, por su código. */
const TIENDAS: Record<string, string> = {
    plazavea: 'Plaza Vea',
    oechsle: 'Oechsle',
    cord_oechsle: 'Cord Oechsle',
    promart: 'Promart',
    realplaza: 'Real Plaza',
    'fp-inkafarma': 'InkaFarma',
};
/**
 * Dónde se ve cada tienda de Intercorp (todas corren sobre VTEX, con buscador público). Cord Oechsle se vende en la web de Oechsle;
 * InkaFarma y Real Plaza no se buscan todavía (otra plataforma o dirección sin confirmar).
 */
export const WEB_DE_TIENDA: Record<string, string> = {
    plazavea: 'www.plazavea.com.pe',
    oechsle: 'www.oechsle.pe',
    promart: 'www.promart.pe',
};

/** La dirección de la ficha en la búsqueda pública de una tienda, solo si es de esa misma tienda y por https. */
export function enlaceDeBusquedaPublica(respuesta: unknown, dominio: string): string | null {
    const lista = Array.isArray(respuesta) ? respuesta : [];
    for (const p of lista) {
        const url = typeof p?.link === 'string' ? p.link : '';
        try {
            const u = new URL(url);
            if (u.protocol === 'https:' && u.hostname === dominio) return url;
        } catch { /* sigue */ }
    }
    return null;
}

export const nombreDeTiendaIntercorp = (codigo: unknown): string | null => {
    const c = texto(codigo);
    return c ? TIENDAS[c.toLowerCase()] ?? c : null;
};

// ── Productos ─────────────────────────────────────────────────────────────

/** Valores de una especificación del portal («Color» → «Beige»), unidos si trae varios. */
function valorDeEspecificacion(spec: any): string | null {
    const valores: any[] = Array.isArray(spec?.specificationFieldValues) ? spec.specificationFieldValues : [];
    const t = valores.map((v) => texto(v?.value)).filter(Boolean);
    return t.length ? [...new Set(t)].join(', ') : null;
}

function especificaciones(lista: unknown): Record<string, string> {
    const salida: Record<string, string> = {};
    for (const spec of Array.isArray(lista) ? lista : []) {
        const nombre = texto(spec?.name);
        const valor = valorDeEspecificacion(spec);
        if (nombre && valor) salida[nombre] = valor;
    }
    return salida;
}

/** Estado de un SKU como publicación: aprobado en alguna tienda = publicado; pendiente; rechazado u obsoleto = error/pausado. */
function estadoDeSku(sku: any, producto: any): ChannelListingRow['status'] {
    const propio = String(sku?.status ?? producto?.status ?? '').toUpperCase();
    const porTienda: any[] = Array.isArray(sku?.marketplaceStatus) ? sku.marketplaceStatus : [];
    if (porTienda.some((t) => String(t?.status ?? '').toUpperCase() === 'APPROVED') || propio === 'APPROVED') return 'published';
    if (propio === 'REJECTED') return 'error';
    if (propio === 'OBSOLETE') return 'paused';
    return 'pending';
}

/** Solo se aceptan fotos servidas por https (la IA y el navegador las abren). */
export function esFotoValida(url: unknown): url is string {
    if (typeof url !== 'string') return false;
    try { return new URL(url).protocol === 'https:'; } catch { return false; }
}

/**
 * Un producto del portal (GET /products) como filas. Intercorp no admite variantes ni un «SKU del vendedor»: cada producto es suelto y
 * el único código que pone el vendedor es el UPC. La fila lleva el UPC en `sku`; EcommerceSyncService lo traduce al SKU de Synkro
 * (el producto que tenga ese UPC guardado como EAN, o el que tenga ese SKU). Sin UPC no se puede enlazar (se cuenta aparte).
 */
export function filasDeProductoIntercorp(producto: any): { filas: ChannelListingRow[]; sinSku: number } {
    const skus: any[] = Array.isArray(producto?.skus) ? producto.skus : [];
    const filas: ChannelListingRow[] = [];
    let sinSku = 0;
    const atributos = especificaciones(producto?.productSpecifications);
    const marca = texto(producto?.brand?.name);
    const categoria = texto(producto?.category?.namePath)?.replace(/\/+$/, '') ?? texto(producto?.category?.name);

    for (const s of skus) {
        const sku = texto(s?.upc);
        if (!sku) { sinSku++; continue; }
        const imagenes = (Array.isArray(s?.images) ? s.images : []).map((i: any) => i?.imageUrl).filter(esFotoValida);
        const lista = numero(s?.price?.listPrice);
        const venta = numero(s?.price?.price);
        const total = numero(s?.inventory?.totalQuantity) ?? 0;
        const reservado = numero(s?.inventory?.reservedQuantity) ?? 0;
        const d = s?.dimension ?? {};
        // El portal guarda el peso en gramos y las medidas en centímetros.
        const medidas = medidasDe({ weight: d.weight, width: d.width, length: d.length, height: d.height }, { peso: 'g', largo: 'cm' });
        const contenido: ContenidoDeCanal = {
            name: texto(producto?.name) ?? '',
            description: texto(producto?.description) ?? '',
            brand: marca && marca.toUpperCase() !== 'GENÉRICO' && marca.toUpperCase() !== 'GENERICO' ? marca : '',
            atributos: { ...atributos, ...especificaciones(s?.skuSpecifications) },
            ...(Object.keys(medidas).length ? { medidas } : {}),
            ...(categoria ? { category: categoria } : {}),
        };
        filas.push({
            sku,
            upc: sku,
            // Las ventas traen el id del producto: con él se encuentra el enlace.
            externalId: String(producto?.id ?? s?.productId ?? ''),
            variationId: null,
            title: texto(s?.skuName) ?? texto(producto?.name) ?? sku,
            variation: null,
            regularPrice: lista ?? venta,
            salePrice: venta != null && lista != null && venta < lista ? venta : null,
            // Lo reservado ya está apartado para pedidos en curso.
            stock: Math.max(0, Math.trunc(total - reservado)),
            status: estadoDeSku(s, producto),
            permalink: null,
            imageUrl: imagenes[0] ?? null,
            images: imagenes,
            currency: 'PEN',
            productSku: texto(s?.id),
            cuenta: texto(producto?.accountName),
            tiendas: (Array.isArray(s?.marketplaceStatus) ? s.marketplaceStatus : [])
                .filter((t: any) => String(t?.status ?? '').toUpperCase() === 'APPROVED')
                .map((t: any) => String(t?.accountName ?? '').trim())
                .filter(Boolean),
            ...(texto(producto?.category?.id) ? { categoryCode: texto(producto?.category?.id), categoryLabel: categoria } : {}),
            ...(contenido.brand ? { brand: contenido.brand } : {}),
            contenido,
        });
    }
    return { filas, sinSku };
}

// ── Pedidos ───────────────────────────────────────────────────────────────

/**
 * Estado común de un pedido de Intercorp (forma de pedido VTEX):
 *  - ready-for-handling, handling (Para envío) y lo previo → pendiente;
 *  - invoiced (Enviada) → enviado;
 *  - delivered, pending-withdrawal (listo para recoger), retired (recogido) → entregado;
 *  - canceled, in-annulment → cancelado; in-return → devuelto.
 */
export function estadoDeVentaIntercorp(estado: unknown): EstadoDeVenta {
    const e = String(estado ?? '').trim().toLowerCase();
    if (/return|devol/.test(e)) return 'devuelto';
    if (/cancel|annul|anula/.test(e)) return 'cancelado';
    if (['delivered', 'pending-withdrawal', 'retired', 'finished', 'completed'].includes(e)) return 'entregado';
    if (['invoiced', 'shipped'].includes(e)) return 'enviado';
    if (e === 'payment-pending') return 'sin_pagar';
    return 'pendiente';
}

/** ¿Cuenta como venta y mueve el stock? Mientras el pago no se confirma, o si se canceló, todavía no. */
export function ventaCuentaEnIntercorp(estado: unknown): boolean {
    const s = estadoDeVentaIntercorp(estado);
    return s !== 'sin_pagar' && s !== 'cancelado';
}

const totalDe = (pedido: any, id: string): number => {
    const t = (Array.isArray(pedido?.totals) ? pedido.totals : []).find((x: any) => String(x?.id ?? '').toLowerCase() === id.toLowerCase());
    return numero(t?.value) ?? 0;
};

export function costosDeIntercorp(pedido: any): CostosDeVenta {
    const envio = totalDe(pedido, 'Shipping');
    const logistica: any[] = Array.isArray(pedido?.shippingData?.logisticsInfo) ? pedido.shippingData.logisticsInfo : [];
    const recojo = String(pedido?.shippingData?.address?.addressType ?? '').toLowerCase() === 'pickup'
        || logistica.some((l) => /pickup|retiro/i.test(`${l?.selectedDeliveryChannel ?? ''} ${l?.selectedSla ?? ''}`));
    let tipo: CostosDeVenta['shippingType'] = 'sin_dato';
    if (envio > 0) tipo = 'comprador';
    else if (recojo) tipo = 'retiro';
    else if (logistica.length) tipo = 'gratis';
    return {
        shippingPaid: r2(envio),
        shippingSellerCost: null,
        shippingType: tipo,
        // VTEX da los descuentos en negativo.
        discountAmount: r2(Math.abs(totalDe(pedido, 'Discounts'))),
        discountSellerFunded: null,
    };
}

/** El portal da las fechas sin zona y en hora de Perú (lo confirma su historial frente a la hora de emisión de la factura, en UTC). */
const fecha = (v: unknown): Date | null => fechaFalabella(v, '-05:00');

/** Traduce un pedido del portal (GET /orders) al formato común. */
export function normalizarPedidoIntercorp(pedido: any): ChannelOrder {
    const cliente = pedido?.clientProfileData ?? {};
    const direccion = pedido?.shippingData?.address ?? {};
    const logistica: any[] = Array.isArray(pedido?.shippingData?.logisticsInfo) ? pedido.shippingData.logisticsInfo : [];
    const paquetes: any[] = Array.isArray(pedido?.packageAttachment?.packages) ? pedido.packageAttachment.packages : [];
    const paquete = paquetes[paquetes.length - 1] ?? {};
    const estado = (texto(pedido?.status) ?? 'desconocido').toLowerCase();
    const nombre = unir(cliente?.firstName, cliente?.lastName) ?? texto(direccion?.receiverName);
    const transportista = texto(paquete?.courier) ?? texto(logistica[0]?.deliveryCompany);
    const rastreo = texto(paquete?.trackingNumber);
    const metodo = texto(logistica[0]?.selectedSla) ?? texto(logistica[0]?.selectedDeliveryChannel);
    const tienda = nombreDeTiendaIntercorp(pedido?.marketplace?.accountName ?? pedido?.marketplace?.id);

    const lineas: OrderLine[] = (Array.isArray(pedido?.items) ? pedido.items : []).map((it: any): OrderLine => ({
        // Las líneas no traen el UPC: el producto se encuentra por el enlace (channelItemId = id del producto en Intercorp) y el SKU
        // de Synkro se completa al registrar la venta.
        sku: null,
        title: texto(it?.name) ?? 'Producto',
        quantity: numero(it?.quantity) ?? 1,
        unitPrice: numero(it?.sellingPrice) ?? numero(it?.price) ?? 0,
        listPrice: numero(it?.listPrice),
        shippingAmount: null,
        status: estado,
        trackingCode: rastreo,
        carrier: transportista,
        shippingType: texto(logistica[0]?.selectedDeliveryChannel),
        channelItemId: texto(it?.productId),
        channelVariationId: texto(it?.id),
        variant: null,
    }));

    const creada = fecha(pedido?.creationDate) ?? new Date();
    const entregaEstimada = fecha(logistica[0]?.shippingEstimateDate);
    const costos = costosDeIntercorp(pedido);
    const normalized: NormalizedOrder = {
        costs: costos,
        orderNumber: texto(pedido?.id),
        customerName: nombre,
        shipByDate: null,
        lines: lineas,
        details: {
            customer: {
                name: nombre,
                email: texto(cliente?.email),
                phone: texto(cliente?.phone),
                document: texto(cliente?.document),
            },
            shipping: {
                method: metodo,
                status: estado,
                trackingCode: rastreo,
                carrier: transportista,
                shipBy: null,
                deliveryBy: entregaEstimada ? entregaEstimada.toISOString() : null,
                address: {
                    line: unir(direccion?.street, direccion?.number, direccion?.complement),
                    city: texto(direccion?.neighborhood) ?? texto(direccion?.city),
                    region: texto(direccion?.state),
                    country: texto(direccion?.country),
                    postalCode: texto(direccion?.postalCode),
                    receiver: texto(direccion?.receiverName),
                    notes: texto(direccion?.reference),
                },
            },
            payment: {
                method: texto(pedido?.paymentMethod),
                status: null,
                paidAmount: numero(pedido?.value),
                installments: null,
                approvedAt: null,
            },
            notes: tienda ? `Vendido en ${tienda}` : null,
            channelStatus: estado,
        },
    };

    return {
        externalId: String(pedido?.id ?? ''),
        paid: ventaCuentaEnIntercorp(estado),
        channelStatus: estado,
        saleState: estadoDeVentaIntercorp(estado),
        costs: costos,
        totalAmount: numero(pedido?.value) ?? numero(pedido?.marketplacePaymentValue) ?? 0,
        currency: 'PEN',
        orderDate: creada,
        normalized,
    };
}

/** Fecha AAAA-MM-DD en hora de Perú, como la pide el filtro de pedidos del portal. */
export function fechaDeFiltroIntercorp(d: Date): string {
    return new Date(d.getTime() - 5 * 3_600_000).toISOString().slice(0, 10);
}
