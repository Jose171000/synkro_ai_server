import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import axios, { AxiosRequestConfig } from 'axios';
import { createHash } from 'crypto';
import {
    ChannelAuth,
    ChannelClient,
    ChannelListingRow,
    ChannelListingsResult,
    ChannelOrder,
    ChannelOrdersQuery,
    ChannelOrdersResult,
} from '../channels/channel-types';
import {
    enlaceDeBusquedaPublica, fechaDeFiltroIntercorp, filasDeProductoIntercorp, nombreDeTiendaIntercorp, normalizarCorreoDeIntercorp,
    normalizarPedidoIntercorp, WEB_DE_TIENDA,
} from './intercorp-mapping';
import { calcularStockIntercorp } from './producto-intercorp';

/** Acceso (login y renovación del token). */
const API_ACCESO = 'https://prd.api.sellercenter.pe/sellercenter';
/** Productos, pedidos y categorías. */
const API_PRINCIPAL = 'https://inretail.mysellercenter.com/sellercenter/api/v1';
/** Datos maestros: atributos de cada categoría y las tiendas donde se puede vender. */
const API_MAESTROS = 'https://prd.api.back.mp.sellercenter.pe/master-data/v1';
/** Crear productos (el portal usa la v2). */
const API_PRODUCTOS_V2 = 'https://prd.api.back.mp.sellercenter.pe/seller-product-service/v2';
/** Subida de fotos del portal, con el token fijo que va en su código público (no es de la cuenta). */
const API_FOTOS = 'https://us-central1-pe-gcp-marketplace-01.cloudfunctions.net/fun-prod-upload-image/v1/image/upload';
const TOKEN_FOTOS = () => process.env.INTERCORP_IMAGE_TOKEN
    || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJNYXJrZXRwbGFjZSIsIm5hbWUiOiJQcm9kIEZ1bmN0aW9uIEltYWdlIE1hbmFnZXIiLCJpYXQiOjI4MDQyMDIwMTZ9.P3LwNaXmtxLmGhUcedQOYkmTc-kTws6wp56B9nOiXl4';
/** Datos del vendedor. */
const API_VENDEDOR = 'https://prd.api.mp.sellercenter.pe/seller-service/v1';
/**
 * Clave fija que el portal manda en el login y en la renovación. No es un secreto de la cuenta: va en el código público del portal
 * (sellercenter.intercorpretail.pe) para todos los vendedores. Se puede cambiar por variable de entorno si Intercorp la rota.
 */
const CLAVE_DEL_PORTAL = () => process.env.INTERCORP_PORTAL_API_KEY || '2MHMdfPMTgBKO9avz85yux74vtrS4eVFMlNXhN3rbPeEzLuh';

const PAGINA = 50;
const MAX_PRODUCTOS = 5000;
const TIMEOUT_MS = 25_000;
/** El portal entrega por defecto los pedidos de los últimos 30 días; la consulta periódica mira 30 días hacia atrás para captar cambios de estado. */
const DIAS_DE_CAMBIOS = 30;
/** Se renueva el token un poco antes de que venza (dura 24 h). */
const MARGEN_MS = 10 * 60_000;

/** Traduce un error del portal de Intercorp a un mensaje claro en español. */
export function describirErrorIntercorp(error: any): string {
    const status = error?.response?.status;
    const data = error?.response?.data;
    if (status === 401 || status === 403) return 'Intercorp rechazó el acceso: el correo o la contraseña no son correctos, o el usuario no tiene permiso.';
    if (status === 404) return 'Intercorp no encontró lo pedido. Puede que hayan cambiado su portal: avisa al equipo de Synkro.';
    if (status === 429) return 'Intercorp limitó las peticiones. Inténtalo de nuevo en unos segundos.';
    if (status && status >= 500) return `Intercorp tiene un problema en este momento (HTTP ${status}). Inténtalo de nuevo más tarde.`;
    if (typeof data === 'string' && /<html|<!doctype/i.test(data)) return 'Intercorp devolvió una página web en vez de datos. Puede que hayan cambiado su portal: avisa al equipo de Synkro.';
    if (!error?.response && (error?.code || error?.request)) return `No se pudo contactar con Intercorp (${error?.code || error?.message || 'error de red'}).`;
    const detalle = typeof data?.message === 'string' ? data.message : typeof data?.errorMessage === 'string' ? data.errorMessage : null;
    return `Error de Intercorp${status ? ` (HTTP ${status})` : ''}: ${detalle ?? error?.message ?? 'error desconocido'}`;
}

interface Sesion { accessToken: string; refreshToken: string | null; vence: number }

export interface CategoriaIntercorp { id: string; name: string; namePath: string; path: string; parentId: string | null }
export interface AtributoIntercorp {
    id: string;
    name: string;
    isRequired: boolean;
    isStockKeepingUnit: boolean;
    /** Combo, Radio, Texto o Número. */
    tipo: string;
    valores: { fieldValueId: number | null; value: string }[];
    /** Lo que devolvió Intercorp, para mandarlo de vuelta al crear el producto. */
    crudo: any;
}

/**
 * Cliente de Intercorp Retail Seller Center. No hay API oficial: usa las mismas llamadas que el portal (ver docs/intercorp-integracion.md).
 * Entra con el correo y la contraseña de la cuenta (ChannelAuth.site = correo, ChannelAuth.token = contraseña), guarda la sesión en
 * memoria y la renueva sola. Por ahora solo LEE: productos y pedidos. Mandar stock y precio está apagado hasta probarlo.
 */
@Injectable()
export class IntercorpApiService implements ChannelClient {
    readonly channel = 'intercorp' as const;
    private readonly logger = new Logger('IntercorpApi');
    /** Sesiones abiertas, por cuenta (huella del correo y la contraseña: si cambia la contraseña, se entra de nuevo). */
    private readonly sesiones = new Map<string, Sesion>();
    /** Un solo login a la vez por cuenta. */
    private readonly entrando = new Map<string, Promise<Sesion>>();

    private credenciales(auth: ChannelAuth): { correo: string; clave: string; llave: string } {
        const correo = normalizarCorreoDeIntercorp(auth.site);
        const clave = String(auth.token ?? '');
        if (!correo || !clave) throw new BadRequestException('Faltan el correo o la contraseña de Intercorp.');
        const llave = createHash('sha256').update(`${correo}\u0000${clave}`).digest('hex');
        return { correo, clave, llave };
    }

    private async login(correo: string, clave: string): Promise<Sesion> {
        try {
            const { data } = await axios.post(`${API_ACCESO}/security/v1/login`, { username: correo, password: clave }, {
                headers: { Accept: 'application/json', 'Content-Type': 'application/json', apiKey: CLAVE_DEL_PORTAL() },
                timeout: TIMEOUT_MS,
                maxRedirects: 0,
            });
            return this.sesionDe(data);
        } catch (error: any) {
            if (error instanceof BadRequestException) throw error;
            throw new BadRequestException(describirErrorIntercorp(error));
        }
    }

    private async renovar(refreshToken: string): Promise<Sesion | null> {
        try {
            const { data } = await axios.post(`${API_ACCESO}/security/v1/token/refresh`, { refreshToken }, {
                headers: { Accept: 'application/json', 'Content-Type': 'application/json', apiKey: CLAVE_DEL_PORTAL() },
                timeout: TIMEOUT_MS,
                maxRedirects: 0,
            });
            return this.sesionDe(data);
        } catch {
            return null;
        }
    }

    private sesionDe(respuesta: any): Sesion {
        const d = respuesta?.data ?? respuesta ?? {};
        const accessToken = d.accessToken ?? d.access_token ?? d.token;
        if (!accessToken) {
            throw new BadRequestException(`Intercorp no aceptó el acceso${respuesta?.message ? `: ${respuesta.message}` : '. Revisa el correo y la contraseña.'}`);
        }
        const segundos = Number(d.expiresIn ?? d.expires_in) || 86_400;
        return { accessToken, refreshToken: d.refreshToken ?? d.refresh_token ?? null, vence: Date.now() + segundos * 1000 };
    }

    /** Un token válido para la cuenta: el guardado, uno renovado o uno nuevo. */
    private async token(auth: ChannelAuth, forzar = false): Promise<string> {
        const { correo, clave, llave } = this.credenciales(auth);
        const actual = this.sesiones.get(llave);
        if (!forzar && actual && actual.vence - MARGEN_MS > Date.now()) return actual.accessToken;

        let pendiente = this.entrando.get(llave);
        if (!pendiente) {
            pendiente = (async () => {
                const renovada = !forzar && actual?.refreshToken ? await this.renovar(actual.refreshToken) : null;
                return renovada ?? (await this.login(correo, clave));
            })();
            this.entrando.set(llave, pendiente);
        }
        try {
            const sesion = await pendiente;
            this.sesiones.set(llave, sesion);
            return sesion.accessToken;
        } finally {
            this.entrando.delete(llave);
        }
    }

    /** GET autenticado. Si Intercorp dice que la sesión venció, se entra de nuevo una vez y se reintenta. */
    private async get<T = any>(auth: ChannelAuth, url: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
        const pedir = async (token: string) => {
            const config: AxiosRequestConfig = {
                params,
                headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                timeout: TIMEOUT_MS,
                maxRedirects: 0,
            };
            return (await axios.get<T>(url, config)).data;
        };
        try {
            return await pedir(await this.token(auth));
        } catch (error: any) {
            if (error instanceof BadRequestException) throw error;
            if (error?.response?.status === 401) {
                try { return await pedir(await this.token(auth, true)); }
                catch (otra: any) { throw otra instanceof BadRequestException ? otra : new BadRequestException(describirErrorIntercorp(otra)); }
            }
            throw new BadRequestException(describirErrorIntercorp(error));
        }
    }

    /** Entra con el correo y la contraseña y dice qué vendedor es. */
    async verify(auth: ChannelAuth) {
        const { correo } = this.credenciales(auth);
        await this.token(auth, true);
        let sellerId: string | null = null;
        let nombre: string | null = null;
        try {
            const estado = await this.get<any>(auth, `${API_VENDEDOR}/sellers/status`, { email: correo });
            sellerId = estado?.data?.sellerId != null ? String(estado.data.sellerId) : null;
            if (sellerId) {
                const vendedor = await this.get<any>(auth, `${API_VENDEDOR}/sellers/${encodeURIComponent(sellerId)}`);
                nombre = vendedor?.data?.general?.tradeName ?? vendedor?.data?.general?.businessName ?? null;
            }
        } catch (error: any) {
            // Un usuario secundario puede no tener acceso a los datos del vendedor: se identifica por el nombre de la cuenta de sus productos.
            this.logger.warn(`Intercorp: no se pudieron leer los datos del vendedor (${error?.message}).`);
        }
        if (!sellerId || !nombre) {
            const productos = await this.get<any[]>(auth, `${API_PRINCIPAL}/products`, this.filtroDeProductos(0, 1));
            const cuenta = Array.isArray(productos) ? productos[0]?.accountName : null;
            sellerId = sellerId ?? (cuenta ? String(cuenta) : correo);
            nombre = nombre ?? (cuenta ? String(cuenta) : correo);
        }
        return { accountId: sellerId, nickname: String(nombre).slice(0, 120), currency: 'PEN' };
    }

    private filtroDeProductos(desde: number, cuantos: number) {
        return { from: desde, size: cuantos, fromDate: '', toDate: '', sortBy: 'id', sortOrder: 'desc', text: '', status: '', marketplaces: '', categoryId: '', accountName: '', brandId: '' };
    }

    /** Todos los productos de la cuenta, una fila por UPC. */
    async listListings(auth: ChannelAuth): Promise<ChannelListingsResult> {
        const rows: ChannelListingRow[] = [];
        let sinSku = 0;
        let leidos = 0;
        let incompleto = false;
        for (let desde = 0; ; desde += PAGINA) {
            if (desde >= MAX_PRODUCTOS) { incompleto = true; break; }
            const pagina = await this.get<any[]>(auth, `${API_PRINCIPAL}/products`, this.filtroDeProductos(desde, PAGINA));
            const productos = Array.isArray(pagina) ? pagina : [];
            for (const producto of productos) {
                leidos++;
                const r = filasDeProductoIntercorp(producto);
                rows.push(...r.filas);
                sinSku += r.sinSku;
            }
            if (productos.length < PAGINA) break;
        }
        return { rows, sinSku, productos: leidos, incompleto };
    }

    /**
     * Los pedidos. El portal filtra por fecha de creación (día, hora de Perú) y no por fecha de cambio: la consulta periódica pide los
     * creados en los últimos 30 días, que es donde caen los cambios de estado. Los que esperan el pago no se piden (el portal tampoco los muestra).
     */
    async listOrders(auth: ChannelAuth, query: ChannelOrdersQuery): Promise<ChannelOrdersResult> {
        const ahora = new Date();
        const desde = query.createdFrom ?? new Date((query.updatedFrom ?? ahora).getTime() - DIAS_DE_CAMBIOS * 86_400_000);
        const hasta = query.createdTo ?? ahora;
        const orders: ChannelOrder[] = [];
        let incompleto = false;
        for (let inicio = 0; ; inicio += PAGINA) {
            if (orders.length >= query.max) { incompleto = true; break; }
            const pagina = await this.get<any[]>(auth, `${API_PRINCIPAL}/orders`, {
                from: inicio, size: PAGINA, sortOrder: 'desc', sortBy: 'creationDate',
                text: '', status: '', marketplaces: '', accountName: '', tags: '', paymentProof: '',
                fromDate: fechaDeFiltroIntercorp(desde),
                toDate: fechaDeFiltroIntercorp(new Date(hasta.getTime() + 86_400_000)),
                mustNotHaveStatus: 'payment-pending',
            });
            const crudos = Array.isArray(pagina) ? pagina : [];
            for (const crudo of crudos) {
                const orden = normalizarPedidoIntercorp(crudo);
                if (!orden.externalId) continue;
                if (query.createdFrom && orden.orderDate < query.createdFrom) continue;
                if (query.createdTo && orden.orderDate > query.createdTo) continue;
                orders.push(orden);
            }
            if (crudos.length < PAGINA) break;
        }
        orders.sort((a, b) => b.orderDate.getTime() - a.orderDate.getTime());
        return { orders: orders.slice(0, query.max), incompleto };
    }

    /**
     * La dirección pública del producto en cada tienda donde está aprobado. Las tiendas son VTEX: su búsqueda pública encuentra el
     * producto por su referencia, que es «CUENTA-idDelSku». No usa la sesión del vendedor. Un producto agotado no sale en la búsqueda:
     * esa tienda queda sin enlace (y se conserva el que se hubiera encontrado antes).
     */
    async enlacesPublicos(cuenta: string, skuId: string, tiendas: string[]): Promise<{ tienda: string; nombre: string; url: string }[]> {
        if (!cuenta || !skuId) return [];
        const salida: { tienda: string; nombre: string; url: string }[] = [];
        for (const tienda of [...new Set(tiendas)]) {
            const dominio = WEB_DE_TIENDA[tienda];
            if (!dominio) continue;
            try {
                const { data } = await axios.get(`https://${dominio}/api/catalog_system/pub/products/search`, {
                    params: { fq: `alternateIds_RefId:${cuenta}-${skuId}` },
                    headers: { Accept: 'application/json' },
                    timeout: 10_000,
                    maxRedirects: 0,
                });
                const url = enlaceDeBusquedaPublica(data, dominio);
                if (url) salida.push({ tienda, nombre: nombreDeTiendaIntercorp(tienda) ?? tienda, url });
            } catch (error: any) {
                this.logger.warn(`Intercorp: no se pudo buscar el enlace en ${dominio} (${error?.message}).`);
            }
        }
        return salida;
    }

    // ── Catálogo de Intercorp (solo lectura) ─────────────────────────────

    /** Las categorías finales activas del árbol de Intercorp, con su ruta («Tecnología/Audio/Audífonos/…»). */
    async categorias(auth: ChannelAuth): Promise<CategoriaIntercorp[]> {
        const arbol = await this.get<any[]>(auth, `${API_PRINCIPAL}/categories/tree`);
        const salida: CategoriaIntercorp[] = [];
        const recorrer = (nodos: any[]) => {
            for (const n of Array.isArray(nodos) ? nodos : []) {
                const hijos = Array.isArray(n?.children) ? n.children : [];
                if (n?.id && !hijos.length && n?.isActive) {
                    salida.push({ id: String(n.id), name: String(n.name ?? ''), namePath: String(n.namePath ?? '').replace(/\/+$/, ''), path: String(n.path ?? ''), parentId: n.parentId ? String(n.parentId) : null });
                }
                recorrer(hijos);
            }
        };
        recorrer(arbol);
        return salida;
    }

    /** Los atributos de una categoría (los de producto; `variante` = los de SKU). */
    async atributosDeCategoria(auth: ChannelAuth, categoryId: string, variante = false): Promise<AtributoIntercorp[]> {
        const r = await this.get<any>(auth, `${API_MAESTROS}/specifications`, {
            sortOrder: 'asc', sortBy: 'id', isActive: 'true', size: 200, from: 0, categoryId, isStockKeepingUnit: String(variante),
        });
        const lista: any[] = Array.isArray(r?.data?.list) ? r.data.list : [];
        return lista.map((s) => ({
            id: String(s.id),
            name: String(s.name ?? ''),
            isRequired: !!s.isRequired,
            isStockKeepingUnit: !!s.isStockKeepingUnit,
            tipo: String(s?.specificationFieldType?.fieldTypeName ?? 'Texto'),
            valores: (Array.isArray(s.specificationFieldValues) ? s.specificationFieldValues : [])
                .filter((v: any) => v?.isActive !== false)
                .map((v: any) => ({ fieldValueId: v.fieldValueId ?? null, value: String(v.value ?? '') })),
            crudo: s,
        }));
    }

    /** Las tiendas de Intercorp donde se puede vender una categoría. */
    async tiendasDeCategoria(auth: ChannelAuth, categoryId: string): Promise<{ id: string; name: string; code: string; accountName: string }[]> {
        const r = await this.get<any>(auth, `${API_MAESTROS}/ecommerce/by-category/${encodeURIComponent(categoryId)}`);
        return (Array.isArray(r?.data) ? r.data : []).map((e: any) => ({
            id: String(e.idSumma ?? e.accountName), name: String(e.nameSumma ?? e.name), code: String(e.code ?? ''), accountName: String(e.accountName ?? ''),
        }));
    }

    /** Marcas registradas en Intercorp que contienen el texto. */
    async marcas(auth: ChannelAuth, texto: string): Promise<{ id: string; name: string; isActive: boolean }[]> {
        const r = await this.get<any[]>(auth, `${API_PRINCIPAL}/brands`, { from: 0, size: 20, sortBy: 'name', sortOrder: 'asc', isActive: 'true', text: texto.trim() });
        return (Array.isArray(r) ? r : []).map((m) => ({ id: String(m.id), name: String(m.name ?? ''), isActive: m.isActive !== false }));
    }

    // ── Crear productos ──────────────────────────────────────────────────

    /**
     * Sube una foto (por su dirección pública) al almacenamiento de Intercorp, como lo hace su portal: la imagen en base64. Devuelve la
     * dirección que Intercorp le da, que es la que va en el producto.
     */
    async subirFoto(url: string, nombre: string): Promise<string> {
        let datos: Buffer;
        let formato = 'jpeg';
        try {
            const r = await axios.get<ArrayBuffer>(url, { responseType: 'arraybuffer', timeout: TIMEOUT_MS, maxContentLength: 10 * 1024 * 1024 });
            datos = Buffer.from(r.data);
            const tipo = String(r.headers?.['content-type'] ?? '');
            formato = /png/i.test(tipo) ? 'png' : /webp/i.test(tipo) ? 'webp' : 'jpeg';
        } catch (error: any) {
            throw new BadRequestException(`No se pudo descargar la foto ${nombre} para subirla a Intercorp (${error?.message}).`);
        }
        const base64 = datos.toString('base64');
        const archivo = `${nombre.replace(/[^a-zA-Z0-9-_]/g, '-').slice(0, 60)}.${formato === 'jpeg' ? 'jpg' : formato}`;
        try {
            const { data } = await axios.post(API_FOTOS, {
                base64data: base64, image: base64, errorCode: null, file: `data:image/${formato};base64,${base64}`, fileSize: datos.length, id: archivo, name: archivo,
            }, { headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${TOKEN_FOTOS()}` }, timeout: 60_000, maxBodyLength: 20 * 1024 * 1024 });
            const subida = Array.isArray(data?.data) ? data.data[0] : data?.data ?? data;
            const direccion = subida?.url ?? subida?.imageUrl ?? subida?.publicUrl ?? subida?.link;
            if (typeof direccion !== 'string' || !direccion.startsWith('https://')) {
                this.logger.warn(`Intercorp: respuesta inesperada al subir una foto: ${JSON.stringify(data).slice(0, 400)}`);
                throw new BadRequestException('Intercorp recibió la foto pero no devolvió su dirección.');
            }
            return direccion;
        } catch (error: any) {
            if (error instanceof BadRequestException) throw error;
            throw new BadRequestException(`Intercorp no aceptó la foto ${nombre}: ${describirErrorIntercorp(error)}`);
        }
    }

    /** Crea el producto en Intercorp (queda en revisión de Intercorp antes de mostrarse). Devuelve lo que responde el portal. */
    async crearProducto(auth: ChannelAuth, cuerpo: Record<string, any>): Promise<any> {
        const enviar = async (token: string) => (await axios.post(`${API_PRODUCTOS_V2}/products`, cuerpo, {
            headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Accept-Language': 'es-ES' },
            timeout: 60_000, maxRedirects: 0,
        })).data;
        try {
            return await enviar(await this.token(auth));
        } catch (error: any) {
            if (error instanceof BadRequestException) throw error;
            if (error?.response?.status === 401) {
                try { return await enviar(await this.token(auth, true)); } catch (otra: any) { error = otra; }
            }
            const data = error?.response?.data;
            const detalle = typeof data === 'object' ? JSON.stringify(data).slice(0, 600) : String(data ?? '').slice(0, 300);
            this.logger.warn(`Intercorp: no se creó el producto (HTTP ${error?.response?.status}): ${detalle}`);
            throw new BadRequestException(`Intercorp rechazó el producto: ${data?.message ?? data?.errorMessage ?? describirErrorIntercorp(error)}${detalle && !data?.message ? ` (${detalle})` : ''}`);
        }
    }

    /** PUT autenticado (escritura). Si la sesión venció, entra de nuevo una vez. El error lleva lo que respondió Intercorp. */
    private async put<T = any>(auth: ChannelAuth, url: string, cuerpo: unknown): Promise<T> {
        const enviar = async (token: string) => (await axios.put<T>(url, cuerpo, {
            headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Accept-Language': 'es-ES' },
            timeout: TIMEOUT_MS, maxRedirects: 0,
        })).data;
        try {
            return await enviar(await this.token(auth));
        } catch (error: any) {
            if (error instanceof BadRequestException) throw error;
            if (error?.response?.status === 401) {
                try { return await enviar(await this.token(auth, true)); } catch (otra: any) { error = otra; }
            }
            const data = error?.response?.data;
            const detalle = typeof data === 'object' ? JSON.stringify(data).slice(0, 400) : String(data ?? '').slice(0, 300);
            this.logger.warn(`Intercorp: PUT ${url} falló (HTTP ${error?.response?.status}): ${detalle}`);
            throw new BadRequestException(`Intercorp no aceptó el cambio: ${data?.message ?? data?.errorMessage ?? describirErrorIntercorp(error)}`);
        }
    }

    /**
     * Stock de un producto en Intercorp. Intercorp no tiene variantes: el producto enlazado tiene un solo SKU. Antes de escribir se lee
     * el producto (para no tocar otro) y su stock reservado: Intercorp guarda un total del que descuenta lo reservado para pedidos en
     * curso, y esas ventas Synkro ya las descontó, así que el total que se envía es el stock de Synkro más lo reservado.
     * El precio todavía no se envía.
     */
    async setInventory(
        auth: ChannelAuth,
        target: { externalId: string; variationId: string | null; sku?: string },
        values: { stock: number | null; price?: number | null },
    ): Promise<void> {
        if (values.stock === null || values.stock === undefined) return;
        if (!target.externalId) throw new BadRequestException('La publicación de Intercorp no tiene el id del producto: vuelve a importar desde Intercorp.');
        const producto = await this.get<any>(auth, `${API_PRINCIPAL}/products/${encodeURIComponent(target.externalId)}`);
        const datos = producto?.data ?? producto;
        if (String(datos?.id ?? '') !== String(target.externalId)) {
            throw new BadRequestException(`Intercorp no devolvió el producto ${target.externalId}. No se envió nada.`);
        }
        const objetivo = calcularStockIntercorp(datos, values.stock);
        await this.put(auth, `${API_PRINCIPAL}/sku/inventories/${encodeURIComponent(objetivo.skuId)}`, { totalQuantity: objetivo.totalQuantity });
        this.logger.log(`Intercorp: stock de ${target.externalId} (SKU ${objetivo.skuId}) = ${values.stock} disponibles + ${objetivo.reservado} reservados.`);
    }
}
