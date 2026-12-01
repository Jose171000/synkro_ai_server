import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { SyncScope, SyncService } from '../sync.service';
import { EcommerceSyncService } from '../channels/ecommerce-sync.service';
import { RipleyApiService } from './ripley-api.service';
import { RipleyCatalogoService } from './ripley-catalogo.service';
import { RipleyMarcasService } from './ripley-marcas.service';
import { columnasDeOfertaVigente, skuPermitidoParaRipley } from './ripley-oferta';
import { RipleyTurnos } from './ripley-turnos';
import { armarCsv, columnasDeAtributos, decidirReenvio, EnvioARipley, filaDeRipley, MAX_NOMBRE, ProductoParaRipley, resumenParaSku, SituacionDeEnvio, validarProductoParaRipley } from './ripley-publicacion';
import { MARCA_GENERICA } from './ripley-marcas';
import { ajustarAUnaLista } from '../../ai/ripley-atributos';
import { unirAjustes, valorConAjuste } from '../../products/ajustes-de-canal';
import { EjeSynkro, InfoVariantesDeCategoria, revisarCompatibilidad } from '../../products/compatibilidad-variantes';
import { etiquetaDe } from '../../products/variantes';
import { tituloDeVariante } from '../../products/titulos-de-variante';

/** El interruptor de la publicación: apagado por defecto. Aparte del de stock y precio (RIPLEY_PUSH_ENABLED). */
const publicacionEncendida = () => process.env.RIPLEY_PUBLISH_ENABLED === 'true';
/** Tope de productos por envío: un piloto o una familia, nunca el catálogo entero de golpe. */
const MAX_PRODUCTOS_POR_ENVIO = 50;

/**
 * La descripción completa que va a Ripley: la ficha HTML estándar de la agencia (la misma de los demás canales que aceptan HTML) si el
 * producto la tiene y la generó la IA. Ya no gana el texto corto con etiquetas sueltas que la IA redacta para Ripley: tenía <b> y <li> y por eso se tomaba
 * por una ficha, y Ripley mostraba solo unas viñetas en vez de la ficha completa. Sin ficha estándar: el HTML propio de Ripley, y como
 * respaldo el texto.
 */
export function descripcionParaRipley(attrs: Record<string, any>, p: any): string {
    const propia = String(attrs.ripley?.description ?? '').trim();
    const propiaEsHtml = /<[a-z][\s\S]*>/i.test(propia);
    const estandar = String(attrs.descriptionHtml ?? '').trim();
    // La ficha estándar es la que generó la IA (queda marcada en _ia); una ficha HTML traída de otro canal no desplaza al HTML propio de Ripley.
    const estandarDeLaIA = Array.isArray(attrs._ia) && attrs._ia.includes('descriptionHtml');
    if (estandar && estandarDeLaIA) return estandar;
    // Si el producto lleva el registro de lo escrito por la IA, una ficha que la persona editó a mano en Synkro (ya no figura como de la IA)
    // sigue siendo la del producto: solo una copia idéntica a la traída de un canal queda por debajo del HTML propio de Ripley.
    const normalizar = (t: unknown) => String(t ?? '').replace(/s+/g, ' ').trim();
    const esDeOtroCanal = Object.values<any>(attrs._importado ?? {}).some((i) => normalizar(i?.description) === normalizar(estandar));
    if (estandar && Array.isArray(attrs._ia) && !esDeOtroCanal) return estandar;
    return String((propiaEsHtml ? propia : '') || estandar || propia || p.aiDescription || p.description || '').trim();
}
/** Espera entre reintentos al consultar si un SKU ya existe en Ripley (su límite de peticiones es bajo). */
const LIMITE_ESPERA_MS = process.env.NODE_ENV === 'test' ? 1 : 1200;
/** Respiro entre productos al armar un envío de muchos, para no chocar con el límite de consultas de Ripley. */
const PAUSA_ENTRE_PRODUCTOS_MS = process.env.NODE_ENV === 'test' ? 0 : 400;
/** Líneas del reporte de errores que se leen: un envío de una carga masiva puede traer muchas. */
const LINEAS_DE_ERROR = 200;

/** Cómo terminó el envío de los productos de una carga masiva. */
export interface ResultadoDeLoteARipley {
    importId: string | number | null;
    productImportId?: string | number | null;
    enviados: { id: string; sku: string }[];
    rechazados: { id: string; sku: string; motivo: string }[];
    /** No se enviaron por algo pasajero (límite de Ripley): se pueden volver a intentar más tarde. */
    porReintentar: string[];
    /** Enviados con la marca GENÉRICO porque la suya no está en el catálogo de Ripley. */
    genericos: { id: string; sku: string; marca: string }[];
}

export interface VistaPreviaDeRipley {
    categoria: { id: string; ruta: string } | null;
    /** `sola`: producto sin variantes · `una`: variantes en UNA publicación · `separadas`: cada variante como producto aparte. */
    publicaComo: 'sola' | 'una' | 'separadas';
    avisosDeVariantes: string[];
    productos: { sku: string; nombre: string; precio: number | null; stock: number | null; errores: string[]; avisos: string[] }[];
    /** SKU que YA existen como oferta en Ripley: enviarlos actualizaría esas fichas en vez de crear nuevas. */
    yaEnRipley: { sku: string; offerId: string | number | null; productSku: string | null; titulo: string | null }[];
    /** SKU para los que no se pudo comprobar si ya existen en Ripley (límite de peticiones, red): hay que reintentar antes de enviar. */
    sinComprobar: string[];
    /** Problemas generales (sin categoría, demasiados productos…). */
    errores: string[];
    puedeEnviar: boolean;
    /** Productos que saldrían como GENÉRICO porque su marca no está en el catálogo (solo si se pidió esa sustitución). */
    genericos?: { sku: string; marca: string }[];
    envioEncendido: boolean;
    skusNoPermitidos: string[];
    columnas: number;
    csv: string;
    /** El producto ya se envió a Ripley y está pendiente o ya procesado: no se puede reenviar (evita duplicados). */
    bloqueo: { situacion: SituacionDeEnvio; motivo: string; importId: string | number; productImportId: string | number | null } | null;
}

/**
 * Publica en Ripley (OF01) productos nuevos desde Synkro: arma el CSV con lo que el producto ya tiene guardado para Ripley,
 * lo valida ANTES de enviarlo y solo lo envía con interruptor encendido, SKU permitido y confirmación expresa.
 * Con variantes: las que caben en UNA publicación van con el mismo `variant_id`; las que no, como productos separados.
 */
@Injectable()
export class RipleyPublicacionService {
    private readonly logger = new Logger('RipleyPublicacion');
    /** SKU que se están enviando AHORA: un segundo clic (o una segunda petición) del mismo producto no puede mandarlo dos veces. */
    private readonly enVuelo = new Set<string>();

    constructor(
        private readonly sync: SyncService,
        private readonly ecommerce: EcommerceSyncService,
        private readonly ripley: RipleyApiService,
        private readonly catalogo: RipleyCatalogoService,
        private readonly marcas: RipleyMarcasService,
        @Optional() private readonly turnos?: RipleyTurnos,
    ) { }

    /** Lo que se enviaría, con sus problemas y el CSV. NO envía nada ni escribe en ningún sitio. */
    async vistaPrevia(scope: SyncScope, productId: string, opciones: { alGrupo?: boolean } = {}): Promise<VistaPreviaDeRipley> {
        return (await this.armar(scope, productId, opciones)).vista;
    }

    private async armar(scope: SyncScope, productId: string, opciones: { alGrupo?: boolean; marcaGenericaSiNoVale?: boolean; connectionId?: string; actualizacion?: boolean }): Promise<{ vista: VistaPreviaDeRipley; filas: Record<string, string>[]; atributos: string[]; familia: any[] }> {
        const genericos: { sku: string; marca: string }[] = [];
        // Sin la lista de marcas cargada todo parecería «no válido»: ahí no se sustituye ninguna.
        const puedeSustituir = !!opciones.marcaGenericaSiNoVale && ((await this.marcas.todas?.())?.length ?? 1) > 0;
        const base = { categoria: null, publicaComo: 'sola' as const, avisosDeVariantes: [] as string[], productos: [], yaEnRipley: [] as VistaPreviaDeRipley['yaEnRipley'], sinComprobar: [] as string[], puedeEnviar: false, envioEncendido: publicacionEncendida(), skusNoPermitidos: [] as string[], columnas: 0, csv: '', bloqueo: null };
        const familia: any[] = opciones.alGrupo ? await this.sync.familiaDe(scope, productId) : [await this.sync.findScopedProduct(scope, productId)];
        const grupo = familia.length > 1 ? (familia[0] as any).group ?? null : null;

        const sinFilas = (vista: VistaPreviaDeRipley) => ({ vista, filas: [], atributos: [], familia });
        if (familia.length > MAX_PRODUCTOS_POR_ENVIO) return sinFilas({ ...base, errores: [`Un envío admite hasta ${MAX_PRODUCTOS_POR_ENVIO} productos y este tiene ${familia.length}.`] });
        const ids = familia.map((p) => (p.marketplaceIds as any)?.ripley_category_id).find((x) => String(x ?? '').trim());
        if (!ids) return sinFilas({ ...base, errores: ['El producto no tiene categoría de Ripley: usa «Preparar para Ripley» y elige una.'] });
        const categoryId = String(ids);

        let campos;
        try { campos = await this.catalogo.campos(categoryId); }
        catch { return sinFilas({ ...base, errores: [`La categoría ${categoryId} no está en el catálogo de Ripley importado.`] }); }
        const ruta = campos.path;
        const camposValidacion = campos.campos.map((c) => ({ name: c.name, label: c.label, required: c.required, isVariant: c.isVariant }));

        // ¿Las variantes caben en UNA publicación? Se compara con lo que admite la categoría (el mismo cálculo del aviso de la app).
        let publicaComo: 'sola' | 'una' | 'separadas' = 'sola';
        let avisosDeVariantes: string[] = [];
        let mapeo: { eje: string; atributo: string }[] = [];
        const ejes: EjeSynkro[] = grupo?.axes ?? [];
        if (grupo) {
            const ejesDeCanal: InfoVariantesDeCategoria['ejes'] = [];
            for (const c of campos.campos.filter((x) => x.isVariant)) {
                const options = c.options ?? (c.listCode ? await this.catalogo.listaCompleta(c.listCode) : undefined);
                ejesDeCanal.push({ id: c.name, label: c.label, required: c.required, ...(options?.length ? { options } : {}) });
            }
            const info: InfoVariantesDeCategoria = { canal: 'ripley', categoryId, ruta, admite: ejesDeCanal.length > 0, ejes: ejesDeCanal, ajustes: unirAjustes(familia.map((p) => p.aiAttributes as any), 'ripley') };
            const r = revisarCompatibilidad(ejes, info);
            publicaComo = r.publicaComo;
            avisosDeVariantes = r.avisos;
            mapeo = r.mapeo;
        }

        // El código del grupo viaja a Ripley como variant_id: si es el SKU de OTRO producto de la tienda, Ripley los mezclaría en una sola ficha.
        if (grupo && publicaComo === 'una' && String(grupo.parentSku ?? '').trim()) {
            const ajeno = await this.sync.productoAjenoConSku?.(scope, String(grupo.parentSku), familia.map((p) => p.id));
            if (ajeno) return sinFilas({ ...base, categoria: { id: categoryId, ruta }, errores: [`El código del grupo de variantes («${grupo.parentSku}») es el SKU de otro producto de la tienda («${ajeno.name}»). Ripley los mezclaría en una sola ficha. Cambia el código del grupo antes de enviarlo.`] });
        }

        // Actualizar lo que ya está en Ripley: se lee la oferta de hoy para mandarla igual (sin tocar precio, stock ni descuento).
        const existentes = opciones.actualizacion ? await this.yaEnRipley(scope, familia.map((p) => p.sku), opciones.connectionId) : null;
        const productos: VistaPreviaDeRipley['productos'] = [];
        const filas: Record<string, string>[] = [];
        const atributosDeColumna = columnasDeAtributos(campos.campos);
        for (const p of familia) {
            const attrs = ((p.aiAttributes as any) || {}) as Record<string, any>;
            const atributos: Record<string, string> = Object.fromEntries(Object.entries(attrs.ripley_attributes ?? {}).map(([k, v]) => [k, String(v)]));
            // El color y la talla de cada variante salen de SUS valores, llevados a la escritura exacta de las listas de Ripley.
            for (const par of mapeo) {
                const valor = p.variantValues?.[par.eje];
                const campo = campos.campos.find((c) => c.name === par.atributo);
                const lista = campo?.options ?? (campo?.listCode ? await this.catalogo.listaCompleta(campo.listCode) : undefined);
                // Si la persona confirmó a qué opción de Ripley corresponde este valor (un color que su lista no tiene), ese ajuste manda.
                const ajustado = valor && lista?.length
                    ? (valorConAjuste({ canal: 'ripley', atributos: attrs, atributo: campo?.label ?? par.atributo, valor, opciones: lista, automatico: ajustarAUnaLista }) ?? null)
                    : (valor ?? null);
                if (ajustado) atributos[par.atributo] = ajustado; else delete atributos[par.atributo];
            }

            const baseNombre = String(attrs.ripley?.name ?? '').trim();
            const nombre = grupo && publicaComo === 'separadas' && baseNombre
                ? (tituloDeVariante(baseNombre, etiquetaDe(p.variantValues ?? {}, ejes as any), ejes.flatMap((e) => e.values), MAX_NOMBRE) ?? baseNombre)
                : baseNombre;
            const marcaEscrita = String(attrs.ripley?.brand ?? attrs.brand ?? 'GENÉRICO').trim();
            let marca = await this.marcas.revisar(marcaEscrita);
            if (!marca.valida && puedeSustituir) {
                genericos.push({ sku: p.sku, marca: marcaEscrita });
                marca = { ...marca, valida: true, canonica: MARCA_GENERICA };
            }
            const imagenes = [...(p.images ?? [])].sort((a: any, b: any) => (a.order ?? 0) - (b.order ?? 0)).map((i: any) => i.url).filter(Boolean);
            const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));

            const producto: ProductoParaRipley = {
                sku: p.sku,
                categoria: { id: categoryId, ruta },
                nombre,
                descripcionCorta: String(attrs.ripley?.shortDescription ?? '').trim(),
                // La descripción completa es la ficha HTML general del producto (Ripley la acepta); el texto de Ripley es el respaldo.
                descripcion: descripcionParaRipley(attrs, p),
                marca: marca.canonica ?? marcaEscrita,
                marcaValida: marca.valida,
                imagenes,
                precio: num(p.price),
                stock: num(p.stock),
                paquete: { largo: num(p.packageLength), ancho: num(p.packageWidth), alto: num(p.packageHeight), peso: num(p.packageWeight) },
                atributos,
                varianteDe: grupo && publicaComo === 'una' ? String(grupo.parentSku ?? '') || null : null,
            };
            let errorDeOferta: string | null = null;
            if (existentes) {
                const viva = existentes.ofertas?.get(p.sku);
                if (viva) {
                    try {
                        producto.ofertaVigente = columnasDeOfertaVigente(viva);
                        producto.precio = Number(producto.ofertaVigente.price);
                        producto.stock = Number(producto.ofertaVigente.quantity);
                    } catch (error: any) { errorDeOferta = String(error?.message ?? 'No se pudo leer la oferta de Ripley.'); }
                } else if (!existentes.sinComprobar.includes(p.sku)) {
                    errorDeOferta = 'Este producto todavía no está en Ripley: publícalo primero desde «Preparar para Ripley».';
                }
            }
            const problemas = validarProductoParaRipley(producto, camposValidacion);
            if (errorDeOferta) problemas.errores.unshift(errorDeOferta);
            productos.push({ sku: p.sku, nombre: producto.nombre.toLocaleUpperCase('es'), precio: producto.precio, stock: producto.stock, ...problemas });
            filas.push(filaDeRipley(producto, atributosDeColumna));
        }

        const { csv, columnas } = armarCsv(filas, atributosDeColumna);
        // La lista de publicación es SU PROPIA variable: sin ella no se permite ninguno. Se pasa '' y no `undefined`, porque con `undefined`
        // la función tomaría por defecto la lista del envío de stock (RIPLEY_PUSH_SKUS, que puede ser «*») y abriría la publicación a todos.
        const skusNoPermitidos = familia.map((p) => p.sku).filter((sku) => !skuPermitidoParaRipley(sku, process.env.RIPLEY_PUBLISH_SKUS ?? ''));
        // ¿Alguno de estos SKU ya existe en Ripley? Entonces el envío actualizaría esa ficha (no crearía una nueva): se avisa antes.
        const { yaEnRipley, sinComprobar } = existentes ?? await this.yaEnRipley(scope, familia.map((p) => p.sku), opciones.connectionId);
        for (const e of yaEnRipley) {
            productos.find((x) => x.sku === e.sku)?.avisos.push(`Este SKU ya está en Ripley (oferta ${e.offerId ?? '—'}${e.titulo ? ` · «${e.titulo}»` : ''}): enviarlo actualizaría esa ficha en vez de crear una nueva.`);
        }
        const vista: VistaPreviaDeRipley = {
            genericos,
            categoria: { id: categoryId, ruta },
            publicaComo: grupo ? publicaComo : 'sola',
            avisosDeVariantes,
            productos,
            yaEnRipley,
            sinComprobar,
            errores: [],
            puedeEnviar: productos.every((x) => x.errores.length === 0),
            envioEncendido: publicacionEncendida(),
            skusNoPermitidos,
            columnas: columnas.length,
            csv,
            bloqueo: await this.bloqueoDe(scope, familia),
        };
        return { vista, filas, atributos: atributosDeColumna, familia };
    }

    /**
     * SKU de la lista que ya existen como oferta en Ripley. Solo consulta. «No existe» solo se afirma cuando Ripley lo dice
     * expresamente; cualquier otro fallo (límite de peticiones, red caída) deja el SKU en `sinComprobar`, nunca como «libre».
     */
    async yaEnRipley(scope: SyncScope, skus: string[], connectionId?: string): Promise<{ yaEnRipley: VistaPreviaDeRipley['yaEnRipley']; sinComprobar: string[]; ofertas?: Map<string, any> }> {
        let auth;
        try { auth = this.ecommerce.authOf(await this.sync.resolveConnection(scope.storeId, 'ripley', connectionId)); } catch { return { yaEnRipley: [], sinComprobar: [...skus] }; }
        const esperar = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
        const yaEnRipley: VistaPreviaDeRipley['yaEnRipley'] = [];
        const sinComprobar: string[] = [];
        const ofertas = new Map<string, any>();
        for (const sku of skus) {
            let resuelto = false;
            for (let intento = 0; intento < 3 && !resuelto; intento++) {
                try {
                    const o = await this.ripley.ofertaPorSku(auth, sku);
                    yaEnRipley.push({ sku, offerId: o?.offer_id ?? null, productSku: o?.product_sku ?? null, titulo: o?.product_title ?? null });
                    ofertas.set(sku, o);
                    resuelto = true;
                } catch (e: any) {
                    const mensaje = String(e?.message ?? '');
                    if (/no tiene una oferta/i.test(mensaje)) resuelto = true; // Ripley dijo expresamente que no existe
                    else if (intento < 2) await esperar(LIMITE_ESPERA_MS * (intento + 1)); // límite de peticiones o fallo pasajero: se reintenta
                }
            }
            if (!resuelto) sinComprobar.push(sku);
        }
        return { yaEnRipley, sinComprobar, ofertas };
    }

    /** El primer producto de la lista que ya se envió a Ripley y no se puede reenviar (pendiente o ya procesado), o null. */
    private async bloqueoDe(scope: SyncScope, familia: any[]): Promise<VistaPreviaDeRipley['bloqueo']> {
        const estados = new Map<string, Awaited<ReturnType<RipleyPublicacionService['estado']>> | null>();
        for (const p of familia) {
            const envio = (((p.aiAttributes as any) || {}) as Record<string, any>).ripley_envio as EnvioARipley | undefined;
            if (!envio?.importId) continue;
            const clave = `${envio.importId}|${envio.productImportId ?? ''}`;
            if (!estados.has(clave)) {
                // Se pregunta a Ripley cómo va ESE envío; si no responde, se decide con la hora del envío.
                estados.set(clave, await this.estado(scope, String(envio.importId), envio.productImportId ? String(envio.productImportId) : undefined).catch(() => null));
            }
            // Un envío puede llevar muchos productos: los errores de otros no liberan (ni bloquean) a este.
            const d = decidirReenvio(envio, resumenParaSku(estados.get(clave) ?? null, p.sku));
            if (d.bloqueado) return { situacion: d.situacion, motivo: d.motivo!, importId: envio.importId, productImportId: envio.productImportId };
        }
        return null;
    }

    /** Deja anotado en cada producto el envío a Ripley: de ahí sale el bloqueo de reenvíos. */
    private async anotarEnvio(familia: any[], envio: EnvioARipley) {
        for (const p of familia) {
            p.aiAttributes = { ...(((p.aiAttributes as any) || {}) as Record<string, any>), ripley_envio: envio } as any;
            await this.sync.saveProduct(p);
        }
    }

    /**
     * Anota un envío que se hizo antes de que Synkro lo recordara (o fuera de Synkro) para que no se pueda duplicar. Comprueba que la
     * importación existe en Ripley. No envía nada.
     */
    async registrarEnvio(scope: SyncScope, productId: string, datos: { importId: string; productImportId?: string; alGrupo?: boolean }) {
        await this.estado(scope, datos.importId, datos.productImportId); // si Ripley no la conoce, falla aquí
        const familia: any[] = datos.alGrupo ? await this.sync.familiaDe(scope, productId) : [await this.sync.findScopedProduct(scope, productId)];
        await this.anotarEnvio(familia, { importId: datos.importId, productImportId: datos.productImportId ?? null, enviadoEn: new Date().toISOString() });
        return { registrados: familia.map((p) => p.sku) };
    }

    /**
     * ENVÍA el producto a Ripley (crea su ficha y su oferta). Escribe en el catálogo REAL de la tienda, así que exige las cuatro
     * cosas a la vez: confirmación expresa, interruptor RIPLEY_PUBLISH_ENABLED encendido, SKU en RIPLEY_PUBLISH_SKUS y cero errores.
     */
    async publicar(scope: SyncScope, productId: string, opciones: { alGrupo?: boolean; confirmar?: boolean; confirmarActualizacion?: boolean; connectionId?: string }) {
        if (opciones.confirmar !== true) throw new BadRequestException('Falta la confirmación expresa para enviar a Ripley.');
        const vista = await this.vistaPrevia(scope, productId, { alGrupo: opciones.alGrupo });
        if (!vista.envioEncendido) throw new BadRequestException('La publicación en Ripley está apagada en el servidor (RIPLEY_PUBLISH_ENABLED). Revisa el envío con la vista previa; para enviar hay que encenderla.');
        if (vista.errores.length) throw new BadRequestException(vista.errores.join(' '));
        if (vista.skusNoPermitidos.length) throw new BadRequestException(`Estos SKU no están en la lista de publicación permitida (RIPLEY_PUBLISH_SKUS): ${vista.skusNoPermitidos.join(', ')}.`);
        // Si no se pudo comprobar si ya existen (Ripley limitó las peticiones…), no se envía a ciegas: podría duplicar o pisar fichas.
        if (vista.sinComprobar.length) {
            throw new BadRequestException(`No se pudo comprobar si estos SKU ya existen en Ripley (${vista.sinComprobar.slice(0, 5).join(', ')}${vista.sinComprobar.length > 5 ? '…' : ''}). Vuelve a revisar el envío en unos segundos.`);
        }
        // SKU que ya están en Ripley: el envío actualizaría esas fichas existentes. Hace falta una confirmación aparte, expresa.
        if (vista.yaEnRipley.length && opciones.confirmarActualizacion !== true) {
            throw new BadRequestException(`Estos SKU ya existen en Ripley (${vista.yaEnRipley.map((e) => e.sku).join(', ')}): enviarlos actualizaría esas fichas en vez de crear nuevas. Si es lo que quieres, confirma la actualización.`);
        }
        // Un producto ya enviado y pendiente de aprobación (o ya procesado) no se reenvía: crearía un duplicado.
        // Un envío ya procesado normalmente se bloquea (duplicaría), pero si TODOS los SKU ya existen en Ripley y se confirmó la actualización,
        // es corregir la ficha existente (título, descripción…), no crear otra. Uno todavía pendiente de aprobación nunca se reenvía.
        if (vista.bloqueo) {
            const esActualizacion = vista.bloqueo.situacion === 'procesado' && opciones.confirmarActualizacion === true
                && vista.productos.length > 0 && vista.yaEnRipley.length === vista.productos.length;
            if (!esActualizacion) throw new BadRequestException(vista.bloqueo.motivo);
        }
        if (!vista.puedeEnviar) {
            const primeros = vista.productos.flatMap((p) => p.errores.map((e) => `${p.sku}: ${e}`)).slice(0, 5);
            throw new BadRequestException(`Hay datos por corregir antes de enviar. ${primeros.join(' · ')}`);
        }
        // Cerrojo: si estos SKU ya se están enviando en este mismo momento (doble clic), no se manda otra vez.
        const skus = vista.productos.map((p) => p.sku);
        if (skus.some((s) => this.enVuelo.has(s))) throw new BadRequestException('Este producto ya se está enviando a Ripley en este momento. Espera a que termine.');
        skus.forEach((s) => this.enVuelo.add(s));
        let r;
        try {
            const conexion = await this.sync.resolveConnection(scope.storeId, 'ripley', opciones.connectionId);
            r = await this.ripley.importarProductosYOfertas(this.ecommerce.authOf(conexion), vista.csv);
            await this.turnos?.marcarEnvio(conexion.id);
            // Se anota en el producto ANTES de soltar el cerrojo: desde este instante cualquier reenvío queda bloqueado.
            const familia: any[] = opciones.alGrupo ? await this.sync.familiaDe(scope, productId) : [await this.sync.findScopedProduct(scope, productId)];
            await this.anotarEnvio(familia, { importId: r.importId, productImportId: r.productImportId, enviadoEn: new Date().toISOString() });
            // Queda como publicación «en proceso» de esa cuenta hasta que Ripley la apruebe (nunca interrumpe el envío ya hecho).
            try { await this.sync.registrarEnvioARipley(familia.map((p) => p.id), conexion.id); } catch (error: any) { this.logger.warn(`No se pudo registrar el envío a Ripley en la lista de publicaciones: ${error?.message}`); }
        } finally {
            skus.forEach((s) => this.enVuelo.delete(s));
        }
        this.logger.log(`Ripley: se enviaron ${vista.productos.length} producto(s) (${vista.productos.map((p) => p.sku).join(', ')}) → importación ${r.importId}.`);
        return { ...r, enviados: vista.productos.map((p) => p.sku), publicaComo: vista.publicaComo };
    }

    /**
     * ENVÍA en UN solo archivo los productos de una carga masiva (Ripley admite un envío de productos cada 15 minutos por tienda,
     * así que de a uno no se puede). Cada producto, o grupo de variantes, pasa las mismas comprobaciones que al publicarlo a mano;
     * el que no las pasa se queda fuera con su motivo y los demás salen. La carga masiva en un canal es la confirmación.
     */
    async publicarLote(scope: SyncScope, productIds: string[], connectionId: string, opciones: { actualizacion?: boolean } = {}): Promise<ResultadoDeLoteARipley> {
        const actualizar = !!opciones.actualizacion;
        const r: ResultadoDeLoteARipley = { importId: null, enviados: [], rechazados: [], porReintentar: [], genericos: [] };
        const pedidos = [...new Set(productIds)];
        const vistos = new Set<string>();
        const aceptadas: { familia: any[]; filas: Record<string, string>[]; atributos: string[]; genericos: { sku: string; marca: string }[] }[] = [];
        const cerrados: string[] = [];
        const soltar = () => cerrados.forEach((s) => this.enVuelo.delete(s));
        try {
            for (const id of pedidos) {
                if (vistos.has(id)) continue;
                let familia: any[];
                try { familia = await this.sync.familiaDe(scope, id); }
                catch (error: any) { r.rechazados.push({ id, sku: '', motivo: String(error?.message ?? 'no se encontró el producto') }); continue; }
                familia.forEach((p) => vistos.add(p.id));
                const rechazar = (motivo: (p: any) => string) => familia.forEach((p) => r.rechazados.push({ id: p.id, sku: p.sku, motivo: motivo(p) }));

                if (!publicacionEncendida()) { rechazar(() => 'La publicación en Ripley está apagada en el servidor.'); continue; }
                // Si estos SKU ya se están enviando ahora mismo, se miran después.
                if (familia.some((p) => this.enVuelo.has(p.sku))) { r.porReintentar.push(...familia.map((p) => p.id)); continue; }
                familia.forEach((p) => { this.enVuelo.add(p.sku); cerrados.push(p.sku); });

                let armado;
                try { armado = await this.armar(scope, familia[0].id, { alGrupo: familia.length > 1, marcaGenericaSiNoVale: !actualizar, connectionId, actualizacion: actualizar }); }
                catch (error: any) { rechazar(() => String(error?.message ?? 'no se pudo preparar el envío')); continue; }
                const { vista } = armado;
                if (vista.errores.length) { rechazar(() => vista.errores.join(' ')); continue; }
                if (vista.skusNoPermitidos.length) { rechazar(() => `SKU fuera de la lista de publicación permitida (RIPLEY_PUBLISH_SKUS): ${vista.skusNoPermitidos.join(', ')}.`); continue; }
                // Al actualizar, un envío anterior ya procesado no bloquea (de eso se trata); uno todavía en proceso espera su turno.
                if (vista.bloqueo && !(actualizar && vista.bloqueo.situacion === 'procesado')) {
                    if (actualizar && vista.bloqueo.situacion === 'pendiente') r.porReintentar.push(...familia.map((p) => p.id));
                    else rechazar(() => vista.bloqueo!.motivo);
                    continue;
                }
                if (vista.sinComprobar.length) { r.porReintentar.push(...familia.map((p) => p.id)); continue; }
                // Nunca se pisa una ficha que ya está en Ripley sin que una persona lo confirme.
                if (vista.yaEnRipley.length && !actualizar) { rechazar(() => `Ya existe en Ripley (${vista.yaEnRipley.map((e) => e.sku).join(', ')}): no se envió para no pisar esa ficha. Si quieres actualizarla, publícala desde el producto.`); continue; }
                if (!vista.puedeEnviar) {
                    rechazar((p) => vista.productos.find((x) => x.sku === p.sku)?.errores.join(' ') || 'Otra variante del mismo producto tiene datos por corregir.');
                    continue;
                }
                aceptadas.push({ familia, filas: armado.filas, atributos: armado.atributos, genericos: vista.genericos ?? [] });
                if (PAUSA_ENTRE_PRODUCTOS_MS) await new Promise((ok) => setTimeout(ok, PAUSA_ENTRE_PRODUCTOS_MS));
            }
            if (!aceptadas.length) return r;

            // Un solo archivo: las columnas de atributos son las de todas las categorías juntas; cada fila llena las suyas.
            const productos = aceptadas.flatMap((a) => a.familia);
            const { csv } = armarCsv(aceptadas.flatMap((a) => a.filas), [...new Set(aceptadas.flatMap((a) => a.atributos))]);
            let envio;
            let conexion;
            try {
                conexion = await this.sync.resolveConnection(scope.storeId, 'ripley', connectionId);
                envio = await this.ripley.importarProductosYOfertas(this.ecommerce.authOf(conexion), csv);
            } catch (error: any) {
                const motivo = String(error?.response?.message ?? error?.message ?? 'error desconocido');
                // «Limitó las peticiones»: Ripley no aceptó nada, se puede volver a mandar sin riesgo de duplicar.
                if (/limit[oó] las peticiones/i.test(motivo)) r.porReintentar.push(...productos.map((p) => p.id));
                else productos.forEach((p) => r.rechazados.push({ id: p.id, sku: p.sku, motivo: `Ripley no recibió el envío: ${motivo}` }));
                return r;
            }
            r.importId = envio.importId;
            r.productImportId = envio.productImportId;
            await this.turnos?.marcarEnvio(connectionId);
            await this.anotarEnvio(productos, { importId: envio.importId, productImportId: envio.productImportId, enviadoEn: new Date().toISOString() });
            try { await this.sync.registrarEnvioARipley(productos.map((p) => p.id), conexion.id); } catch (error: any) { this.logger.warn(`No se pudo registrar el envío a Ripley en la lista de publicaciones: ${error?.message}`); }
            r.enviados = productos.map((p) => ({ id: p.id, sku: p.sku }));
            const idDe = new Map(productos.map((p) => [p.sku, p.id]));
            r.genericos = aceptadas.flatMap((a) => a.genericos).map((g) => ({ ...g, id: idDe.get(g.sku)! }));
            this.logger.log(`Ripley: carga masiva, ${r.enviados.length} producto(s) en un envío → importación ${envio.importId}.`);
            return r;
        } finally {
            soltar();
        }
    }

    /** Cómo va lo enviado: la importación de ofertas (OF02) y la de productos (P42), con los errores si los hay. Solo consulta. */
    async estado(scope: SyncScope, importId: string, productImportId?: string, connectionId?: string) {
        const auth = this.ecommerce.authOf(await this.sync.resolveConnection(scope.storeId, 'ripley', connectionId));
        const ofertas = await this.ripley.estadoDeImportacion(auth, importId);
        const productos = productImportId ? await this.ripley.estadoDeProductos(auth, productImportId).catch(() => null) : null;
        const erroresDeOfertas = Number(ofertas?.lines_in_error) > 0 || ofertas?.status === 'FAILED' ? await this.ripley.reporteDeErrores(auth, 'ofertas', importId, LINEAS_DE_ERROR) : [];
        const erroresDeProductos = productos && (Number(productos?.lines_in_error ?? productos?.transform_lines_in_error) > 0 || productos?.has_transformation_error_report === true)
            ? await this.ripley.reporteDeErrores(auth, 'productos', productImportId!, LINEAS_DE_ERROR) : [];
        const terminado = (s?: string) => ['COMPLETE', 'FAILED', 'CANCELLED'].includes(String(s ?? '').toUpperCase());
        const enCurso = !terminado(ofertas?.status) || (productos ? !terminado(productos?.import_status ?? productos?.status) : false);
        const hayErrores = erroresDeOfertas.length > 0 || erroresDeProductos.length > 0 || String(ofertas?.status).toUpperCase() === 'FAILED';
        return {
            resumen: (enCurso ? 'en-curso' : hayErrores ? 'con-errores' : 'listo') as 'en-curso' | 'con-errores' | 'listo',
            ofertas: { estado: ofertas?.status ?? null, leidas: ofertas?.lines_read ?? null, correctas: ofertas?.lines_in_success ?? null, conError: ofertas?.lines_in_error ?? null },
            productos: productos ? { estado: productos?.import_status ?? productos?.status ?? null, leidas: productos?.transform_lines_read ?? null, correctas: productos?.transform_lines_in_success ?? null, conError: productos?.transform_lines_in_error ?? null } : null,
            errores: { ofertas: erroresDeOfertas, productos: erroresDeProductos },
        };
    }
}
