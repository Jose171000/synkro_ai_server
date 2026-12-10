import { BadRequestException, HttpException, Injectable } from '@nestjs/common';
import axios, { AxiosInstance } from 'axios';
import {
    ChannelAuth, ChannelClient, ChannelListingRow, ChannelListingsResult,
    ChannelOrder, ChannelOrdersQuery, ChannelOrdersResult,
} from '../channels/channel-types';
import { filasDeProductoWoo, normalizarPedidoWoo } from './woo-mapping';
import { UnidadesWoo } from './woo-contenido';

const MAX_PRODUCTOS = 5000;
const MAX_PAGINAS_VARIACIONES = 20;
const CONCURRENCIA = 4;

const texto = (v: any): string | null => {
    if (v === undefined || v === null) return null;
    const s = String(v).trim();
    return s ? s : null;
};

/**
 * Deja la dirección de la tienda en su forma canónica: https://dominio.com
 * Acepta que la peguen sin protocolo, con barra final o con rutas del panel
 * (/wp-admin/...).
 */
export function normalizarSitioWoo(site: string): string {
    const crudo = String(site ?? '').trim();
    const mensaje = 'Escribe la dirección de tu tienda, por ejemplo https://mitienda.com';
    if (!crudo) throw new BadRequestException(mensaje);

    let url: URL;
    try {
        url = new URL(/^https?:\/\//i.test(crudo) ? crudo : `https://${crudo}`);
    } catch {
        throw new BadRequestException(mensaje);
    }
    const host = url.hostname.toLowerCase();
    const local = host === 'localhost' || host === '127.0.0.1';
    if (!host || !/^[a-z0-9.-]+$/.test(host) || (!host.includes('.') && !local)) {
        throw new BadRequestException(mensaje);
    }
    if (url.protocol !== 'https:' && !local) {
        throw new BadRequestException('La tienda debe usar https. Escribe la dirección completa, por ejemplo https://mitienda.com');
    }

    // Se descartan las rutas del panel y de la API; una tienda en subcarpeta conserva la suya.
    const ruta = url.pathname
        .replace(/\/(wp-admin|wp-json|wp-login\.php)(\/.*)?$/i, '')
        .replace(/\/+$/, '');
    return `${url.protocol}//${url.host.toLowerCase()}${ruta}`;
}

/** Ningún mensaje que salga hacia la persona o los registros lleva una clave de WooCommerce. */
const sinClaves = (s: string) => s.replace(/\b(c[ks])_[0-9a-zA-Z]{8,}/g, '$1_…');

/** Qué página devolvió la tienda en lugar de datos: el título suele delatar al firewall (Cloudflare, Wordfence, Imunify…). */
export function resumenHtml(data: any, status?: number): string {
    const cuerpo = typeof data === 'string' ? data : '';
    const titulo = cuerpo.match(/<title[^>]*>([^<]{1,120})<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim();
    return sinClaves(`HTTP ${status ?? '?'}${titulo ? `, página «${titulo}»` : ''}`);
}

/** Traduce un fallo de WooCommerce a un mensaje claro en español. */
export function describirErrorWoo(error: any): string {
    const status = error?.response?.status;
    const data = error?.response?.data;
    const cabecera = String(error?.response?.headers?.['content-type'] ?? '');
    const esHtml = typeof data === 'string'
        && (/<\s*(!doctype|html|body)/i.test(data) || /text\/html/i.test(cabecera));

    if (error?.noJson || esHtml) {
        const detalle = error?.htmlResumen ?? resumenHtml(data, status);
        return `La tienda respondió con una página web en lugar de datos de WooCommerce (${detalle}). Suele pasar por un firewall o plugin de seguridad que bloquea la API desde servidores externos, o porque la dirección no es la de la tienda. Permite las llamadas a /wp-json/ y revisa la URL.`;
    }
    if (status === 401 || status === 403) {
        const motivo = data && typeof data === 'object' ? texto(data.message) : null;
        return 'WooCommerce rechazó las claves. Revisa que la Consumer Key y el Secret sean de lectura y escritura y que su usuario sea Administrador o Gestor de la tienda'
            + (motivo ? sinClaves(`. WooCommerce respondió: «${motivo}»`) : '');
    }
    if (status === 404) {
        return 'No se encontró la API de WooCommerce en esa dirección. Comprueba la URL y que WooCommerce esté activo (y los enlaces permanentes no estén en «Simple»)';
    }
    const mensaje = String(error?.message ?? '');
    const codigo = String(error?.code ?? '');
    const sinRespuesta = !status;
    if (sinRespuesta && (['ECONNREFUSED', 'ENOTFOUND', 'ECONNABORTED', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNRESET'].includes(codigo) || /timeout/i.test(mensaje))) {
        return 'No se pudo conectar con la tienda. Comprueba la dirección, que el sitio esté en línea y que no bloquee las conexiones externas.';
    }
    if (sinRespuesta && /certificate|ssl|self.signed/i.test(mensaje)) {
        return 'No se pudo establecer una conexión segura con la tienda: el certificado SSL no es válido.';
    }
    if (status) {
        const detalle = data && typeof data === 'object' ? texto(data.message) : null;
        return `Error de WooCommerce (HTTP ${status})${detalle ? `: ${detalle}` : ''}`;
    }
    return `No se pudo comunicar con WooCommerce: ${texto(mensaje) ?? 'error desconocido'}`;
}

@Injectable()
export class WooApiService implements ChannelClient {
    readonly channel = 'woocommerce' as const;

    /** Tiendas cuyo servidor borra la cabecera Authorization (sitio + clave): a ellas se les mandan las claves en la dirección. */
    private readonly sinCabecera = new Set<string>();

    private cliente(auth: ChannelAuth, timeout = 20000): AxiosInstance {
        const sitio = normalizarSitioWoo(auth.site);
        const http = axios.create({
            baseURL: `${sitio}/wp-json/wc/v3`,
            timeout,
            auth: { username: auth.token, password: auth.secret ?? '' },
            headers: { 'User-Agent': 'Synkro-AI' },
        });
        this.admitirSinCabecera(http, auth, `${sitio}|${auth.token}`);
        return http;
    }

    /**
     * Algunos hostings borran la cabecera Authorization y WooCommerce rechaza claves correctas. Solo cuando responde 401 se repite
     * la llamada UNA vez con las claves en la dirección (vía admitida por WooCommerce con https); si así funciona, se recuerda.
     * Un 401 significa que no se hizo nada, así que repetir también es seguro al crear o modificar.
     */
    private admitirSinCabecera(http: AxiosInstance, auth: ChannelAuth, tienda: string): void {
        if (!http.interceptors) return; // clientes simulados en pruebas
        http.interceptors.request.use((config: any) => {
            if (config.porDireccion || this.sinCabecera.has(tienda)) {
                config.porDireccion = true;
                delete config.auth;
                config.params = { ...(config.params ?? {}), consumer_key: auth.token, consumer_secret: auth.secret ?? '' };
            }
            return config;
        });
        http.interceptors.response.use(
            (res: any) => {
                if (res.config?.porDireccion) this.sinCabecera.add(tienda);
                return res;
            },
            (error: any) => {
                const config = error?.config;
                if (error?.response?.status !== 401 || !config || config.porDireccion) return Promise.reject(error);
                config.porDireccion = true;
                return http.request(config);
            },
        );
    }

    /** Ejecuta una llamada y convierte cualquier fallo en un mensaje claro. */
    private async llamar(fn: () => Promise<{ data: any; headers?: any }>, opciones: { toleraNoExiste?: boolean } = {}): Promise<{ data: any; paginas: number; noExiste?: boolean }> {
        try {
            const res = await fn();
            if (typeof res.data === 'string') {
                // Una página HTML con código 200: el firewall o la web respondió en lugar de la API.
                throw Object.assign(new Error('Respuesta no JSON'), { noJson: true, htmlResumen: resumenHtml(res.data, (res as any).status) });
            }
            const paginas = Number(res.headers?.['x-wp-totalpages']);
            return { data: res.data, paginas: Number.isFinite(paginas) && paginas > 0 ? paginas : 1 };
        } catch (e: any) {
            if (e instanceof HttpException) throw e;
            // «Ese producto (o variación) ya no existe» no es una tienda mal escrita: se distingue del 404 de «no hay API».
            if (opciones.toleraNoExiste && e?.response?.status === 404 && /invalid_id|not_found/i.test(String(e?.response?.data?.code ?? ''))) {
                return { data: null, paginas: 1, noExiste: true };
            }
            throw new BadRequestException(describirErrorWoo(e));
        }
    }

    private async leerMoneda(http: AxiosInstance): Promise<string | null> {
        try {
            const { data } = await this.llamar(() => http.get('/settings/general/woocommerce_currency'));
            return texto(data?.value) ?? texto(data?.default);
        } catch {
            return null;
        }
    }

    async verify(auth: ChannelAuth) {
        const sitio = normalizarSitioWoo(auth.site);
        const http = this.cliente(auth);
        await this.llamar(() => http.get('/products', { params: { per_page: 1 } }));
        const currency = await this.leerMoneda(http);
        const host = new URL(sitio).host.toLowerCase();
        return { accountId: host, nickname: host, currency };
    }

    /** En qué unidades guarda la tienda el peso y las medidas. Sin poder leerlas no se importan: no se adivinan. */
    private async leerUnidades(http: AxiosInstance): Promise<UnidadesWoo> {
        const leer = async (ajuste: string) => {
            try {
                const { data } = await this.llamar(() => http.get(`/settings/products/${ajuste}`));
                return texto(data?.value) ?? texto(data?.default);
            } catch {
                return null;
            }
        };
        return { peso: await leer('woocommerce_weight_unit'), largo: await leer('woocommerce_dimension_unit') };
    }

    async listListings(auth: ChannelAuth): Promise<ChannelListingsResult> {
        const http = this.cliente(auth);
        const currency = await this.leerMoneda(http);
        const unidades = await this.leerUnidades(http);

        const productos: any[] = [];
        let incompleto = false;
        let pagina = 1;
        let total = 1;
        while (pagina <= total) {
            const { data, paginas } = await this.llamar(() =>
                http.get('/products', { params: { per_page: 100, page: pagina, status: 'any' } }));
            total = paginas;
            productos.push(...(Array.isArray(data) ? data : []));
            if (productos.length >= MAX_PRODUCTOS) {
                incompleto = productos.length > MAX_PRODUCTOS || pagina < total;
                productos.length = Math.min(productos.length, MAX_PRODUCTOS);
                break;
            }
            pagina++;
        }

        // De a pocos a la vez para no saturar una tienda con hosting modesto.
        const rows: ChannelListingRow[] = [];
        let sinSku = 0;
        for (let i = 0; i < productos.length; i += CONCURRENCIA) {
            const lote = productos.slice(i, i + CONCURRENCIA);
            const resultados = await Promise.all(lote.map(async p => {
                const variaciones = String(p?.type).toLowerCase() === 'variable' && p?.variations?.length
                    ? await this.leerVariaciones(http, p.id)
                    : [];
                return filasDeProductoWoo(p, variaciones, currency, new Date(), unidades);
            }));
            for (const r of resultados) {
                rows.push(...r.rows);
                sinSku += r.sinSku;
            }
        }
        return { rows, sinSku, productos: productos.length, incompleto };
    }

    private async leerVariaciones(http: AxiosInstance, productoId: number | string): Promise<any[]> {
        const todas: any[] = [];
        let pagina = 1;
        let total = 1;
        while (pagina <= total && pagina <= MAX_PAGINAS_VARIACIONES) {
            const { data, paginas } = await this.llamar(() =>
                http.get(`/products/${productoId}/variations`, { params: { per_page: 100, page: pagina } }));
            total = paginas;
            todas.push(...(Array.isArray(data) ? data : []));
            pagina++;
        }
        return todas;
    }

    // ─────────────────────────────────────────────────────────────
    // Crear productos (publicar desde Synkro)
    // ─────────────────────────────────────────────────────────────

    /** WooCommerce descarga cada foto desde su dirección al guardar: las llamadas con fotos pueden tardar. */
    private static readonly ESPERA_CON_FOTOS = 120_000;

    /** Crea un producto (simple o variable) y devuelve su id y su dirección. */
    async crearProducto(auth: ChannelAuth, cuerpo: Record<string, any>): Promise<{ id: string; permalink: string | null }> {
        const http = this.cliente(auth, WooApiService.ESPERA_CON_FOTOS);
        const { data } = await this.llamar(() => http.post('/products', cuerpo));
        return { id: String(data?.id), permalink: texto(data?.permalink) };
    }

    /** Cambia campos de un producto ya creado (por ejemplo, ponerle las fotos). */
    async actualizarProducto(auth: ChannelAuth, productoId: string, cuerpo: Record<string, any>): Promise<{ permalink: string | null }> {
        const http = this.cliente(auth, WooApiService.ESPERA_CON_FOTOS);
        const { data } = await this.llamar(() => http.put(`/products/${productoId}`, cuerpo));
        return { permalink: texto(data?.permalink) };
    }

    /** Las variaciones que ya tiene un producto variable (id y SKU). */
    async variacionesDe(auth: ChannelAuth, productoId: string): Promise<{ id: string; sku: string | null }[]> {
        const http = this.cliente(auth);
        return (await this.leerVariaciones(http, productoId)).map(v => ({ id: String(v?.id), sku: texto(v?.sku) }));
    }

    /**
     * Crea variaciones de un producto variable en lotes pequeños. Devuelve una entrada por variación pedida, en el mismo orden:
     * su id si se creó, o el motivo si WooCommerce la rechazó (otras siguen).
     */
    async crearVariaciones(auth: ChannelAuth, productoId: string, cuerpos: Record<string, any>[], tamanoDeLote = 10): Promise<{ id: string | null; error: string | null }[]> {
        const http = this.cliente(auth, WooApiService.ESPERA_CON_FOTOS);
        const salida: { id: string | null; error: string | null }[] = [];
        for (let i = 0; i < cuerpos.length; i += tamanoDeLote) {
            const lote = cuerpos.slice(i, i + tamanoDeLote);
            const { data } = await this.llamar(() => http.post(`/products/${productoId}/variations/batch`, { create: lote }));
            const creadas: any[] = Array.isArray(data?.create) ? data.create : [];
            lote.forEach((_, j) => {
                const r = creadas[j];
                const id = r?.id ? String(r.id) : null;
                salida.push(id ? { id, error: null } : { id: null, error: texto(r?.error?.message) ?? 'WooCommerce no creó la variación.' });
            });
        }
        return salida;
    }

    // ─────────────────────────────────────────────────────────────
    // Pausar, reanudar y quitar
    // ─────────────────────────────────────────────────────────────

    /** Cambia el estado de un producto («draft» lo oculta de la tienda, «publish» lo muestra). `noExiste`: ya no está en la tienda. */
    async cambiarEstadoDeProducto(auth: ChannelAuth, productoId: string, status: 'draft' | 'publish'): Promise<{ noExiste: boolean }> {
        const http = this.cliente(auth);
        const r = await this.llamar(() => http.put(`/products/${productoId}`, { status }), { toleraNoExiste: true });
        return { noExiste: !!r.noExiste };
    }

    /** Manda un producto a la papelera de WordPress (no se borra: se puede restaurar desde allí). */
    async moverProductoAPapelera(auth: ChannelAuth, productoId: string, definitivo = false): Promise<{ noExiste: boolean }> {
        const http = this.cliente(auth);
        const r = await this.llamar(() => http.delete(`/products/${productoId}`, { params: { force: definitivo } }), { toleraNoExiste: true });
        return { noExiste: !!r.noExiste };
    }

    /** Oculta («private») o vuelve a mostrar («publish») variaciones concretas de un producto variable, en lotes. */
    async cambiarEstadoDeVariaciones(auth: ChannelAuth, productoId: string, ids: string[], status: 'private' | 'publish', tamanoDeLote = 50): Promise<{ noExiste: boolean }> {
        const http = this.cliente(auth);
        for (let i = 0; i < ids.length; i += tamanoDeLote) {
            const update = ids.slice(i, i + tamanoDeLote).map(id => ({ id: Number(id), status }));
            const r = await this.llamar(() => http.post(`/products/${productoId}/variations/batch`, { update }), { toleraNoExiste: true });
            if (r.noExiste) return { noExiste: true };
        }
        return { noExiste: false };
    }

    /** Elimina variaciones concretas de un producto variable (las variaciones no tienen papelera: es definitivo), en lotes. */
    async eliminarVariaciones(auth: ChannelAuth, productoId: string, ids: string[], tamanoDeLote = 50): Promise<{ noExiste: boolean }> {
        const http = this.cliente(auth);
        for (let i = 0; i < ids.length; i += tamanoDeLote) {
            const lote = ids.slice(i, i + tamanoDeLote).map(id => Number(id));
            const r = await this.llamar(() => http.post(`/products/${productoId}/variations/batch`, { delete: lote }), { toleraNoExiste: true });
            if (r.noExiste) return { noExiste: true };
        }
        return { noExiste: false };
    }

    /** Todas las categorías de la tienda (id, nombre, categoría padre, cuántos productos tiene). Solo lee. */
    async listarCategorias(auth: ChannelAuth): Promise<{ id: number; name: string; parent: number; count: number; slug: string }[]> {
        const http = this.cliente(auth);
        const todas: any[] = [];
        let pagina = 1;
        let total = 1;
        while (pagina <= total && pagina <= 20) {
            const { data, paginas } = await this.llamar(() => http.get('/products/categories', { params: { per_page: 100, page: pagina, hide_empty: false } }));
            total = paginas;
            todas.push(...(Array.isArray(data) ? data : []));
            pagina++;
        }
        return todas
            .filter(c => c?.id)
            .map(c => ({ id: Number(c.id), name: String(c.name ?? ''), parent: Number(c.parent) || 0, count: Number(c.count) || 0, slug: String(c.slug ?? '') }));
    }

    async setInventory(
        auth: ChannelAuth,
        target: { externalId: string; variationId: string | null },
        values: { stock: number; price?: number | null; /** Descuento con fechas AAAA-MM-DD; precio null lo quita. Sin este campo no se toca el que tenga la tienda. */ descuento?: { precio: number | null; desde?: string | null; hasta?: string | null } },
    ): Promise<void> {
        const http = this.cliente(auth);
        const stock = Math.max(0, Math.trunc(values.stock));
        const ruta = target.variationId
            ? `/products/${target.externalId}/variations/${target.variationId}`
            : `/products/${target.externalId}`;
        const d = values.descuento;
        const cuerpo = {
            manage_stock: true,
            stock_quantity: stock,
            stock_status: stock > 0 ? 'instock' : 'outofstock',
            ...(values.price != null ? { regular_price: values.price.toFixed(2) } : {}),
            // WooCommerce quita la oferta con cadenas vacías; las fechas van en la zona horaria de la tienda.
            ...(d ? {
                sale_price: d.precio != null ? d.precio.toFixed(2) : '',
                date_on_sale_from: d.precio != null && d.desde ? `${d.desde}T00:00:00` : '',
                date_on_sale_to: d.precio != null && d.hasta ? `${d.hasta}T23:59:59` : '',
            } : {}),
        };
        await this.llamar(() => http.put(ruta, cuerpo));
    }

    async listOrders(auth: ChannelAuth, query: ChannelOrdersQuery): Promise<ChannelOrdersResult> {
        const http = this.cliente(auth);
        const params: Record<string, any> = {
            per_page: 100,
            orderby: 'date',
            order: 'desc',
            dates_are_gmt: true,
        };
        if (query.createdFrom) params.after = query.createdFrom.toISOString();
        if (query.createdTo) params.before = query.createdTo.toISOString();
        if (query.updatedFrom) params.modified_after = query.updatedFrom.toISOString();

        const orders: ChannelOrder[] = [];
        let incompleto = false;
        let pagina = 1;
        let total = 1;
        while (pagina <= total) {
            const { data, paginas } = await this.llamar(() =>
                http.get('/orders', { params: { ...params, page: pagina } }));
            total = paginas;
            for (const p of Array.isArray(data) ? data : []) orders.push(normalizarPedidoWoo(p));
            if (orders.length >= query.max) {
                incompleto = orders.length > query.max || pagina < total;
                orders.length = Math.min(orders.length, query.max);
                break;
            }
            pagina++;
        }
        return { orders, incompleto };
    }
}
