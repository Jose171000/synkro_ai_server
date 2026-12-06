import { FalabellaProduct } from './falabella/falabella-api.service';
import { ATRIBUTOS_DE_SISTEMA, claveDeAtributo } from './falabella/falabella-fields';
import { MedidasDeCanal, medidasDe } from './medidas-de-canal';
import { descripcionEnTextoPlano } from './meli/descripcion-meli';

/**
 * Lo que un canal ya tiene de un producto al importarlo y cómo se guarda en Synkro. La regla es la misma para TODOS los canales:
 *  - una copia de referencia por canal (aiAttributes._importado.<canal>) que no se envía a ninguna parte: sirve para comparar,
 *    para que la IA parta de lo real y para recuperar el original si algún día se pisa;
 *  - los campos del producto (descripción HTML y en texto, marca, atributos, peso, medidas, categoría, etiquetas) solo se rellenan
 *    si estaban vacíos: lo que trajo el primer canal se conserva y los siguientes solo completan lo que faltaba.
 */

export type CanalDeImportacion = 'falabella' | 'mercadolibre' | 'woocommerce' | 'shopify' | 'ripley' | 'yavendio' | 'intercorp';

export interface ContenidoDeCanal {
    name: string;
    /** Falabella manda HTML; Mercado Libre, texto plano. */
    description: string;
    brand: string;
    /** Mercado Libre: por id del atributo; los demás canales: por nombre. */
    atributos: Record<string, string>;
    shortDescription?: string;
    medidas?: MedidasDeCanal;
    category?: string;
    tags?: string[];
}

const texto = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const vacio = (v: unknown) => texto(v) === '';
export const pareceHtml = (t: string) => /<\/?[a-z][a-z0-9]*(\s[^>]*)?>/i.test(t);

/** Lo que trae la ficha de Falabella. Todo es opcional: no siempre llega completo. */
export function contenidoDeFichaFalabella(ficha: FalabellaProduct): ContenidoDeCanal {
    const atributos: Record<string, string> = {};
    for (const [nombre, valor] of Object.entries(ficha?.ProductData ?? {})) {
        const v = texto(valor);
        if (v && !ATRIBUTOS_DE_SISTEMA.has(nombre)) atributos[nombre] = v;
    }
    const datos: any = ficha?.ProductData ?? {};
    const medidas = medidasDe({ weight: datos.PackageWeight, width: datos.PackageWidth, length: datos.PackageLength, height: datos.PackageHeight }, { peso: 'kg', largo: 'cm' });
    return { name: texto(ficha?.Name), description: texto(ficha?.Description), brand: texto(ficha?.Brand), atributos, ...conMedidas(medidas) };
}

const conMedidas = (m: MedidasDeCanal) => (Object.keys(m).length ? { medidas: m } : {});

/** Lo que trae una publicación de Mercado Libre; la descripción llega aparte (otra consulta). */
export function contenidoDeItemMeli(item: any, descripcion?: string | null): ContenidoDeCanal {
    const atributos: Record<string, string> = {};
    for (const a of Array.isArray(item?.attributes) ? item.attributes : []) {
        const id = texto(a?.id);
        const valor = texto(a?.value_name);
        if (id && valor && id !== 'SELLER_SKU') atributos[id] = valor;
    }
    const paquete = (dato: string) => atributos[`SELLER_PACKAGE_${dato}`] ?? atributos[`PACKAGE_${dato}`];
    // Mercado Libre escribe la unidad junto al número («500 g»): sin ella no se adivina.
    const medidas = medidasDe({ weight: paquete('WEIGHT'), width: paquete('WIDTH'), length: paquete('LENGTH'), height: paquete('HEIGHT') }, { peso: null, largo: null });
    return { name: texto(item?.title), description: texto(descripcion), brand: atributos.BRAND ?? '', atributos, ...conMedidas(medidas) };
}

/**
 * Las tiendas web (WooCommerce, Shopify) y Ripley: su descripción va al campo de TEXTO, que es lo que sirve para publicar en
 * cualquier canal. La ficha HTML se deja libre para generarla de nuevo para los canales que la aceptan.
 */
const DESCRIPCION_COMO_TEXTO: CanalDeImportacion[] = ['woocommerce', 'shopify', 'ripley', 'yavendio', 'intercorp'];

/** La descripción de un canal (y su descripción corta, si trae otra) en texto plano. */
export function textoDeImportacion(c: { description?: string | null; shortDescription?: string | null }): string {
    const partes = [c.description, c.shortDescription]
        .map((h) => descripcionEnTextoPlano(h).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))))
        .filter(Boolean);
    return [...new Set(partes)].join('\n\n');
}

/** ¿La ficha trae algo que importar? Sirve para contar, en la vista previa, qué se traería. */
export function resumenDeContenido(c: ContenidoDeCanal) {
    return { descripcion: !!c.description, marca: !!c.brand, atributos: Object.keys(c.atributos).length, medidas: !!c.medidas };
}

/** Nombres que un atributo de canal no puede usar: son datos internos del producto o tienen su propio campo. */
const RESERVADOS = new Set(['brand', 'marca', 'descriptionHtml', 'vision', 'estimated', 'ripley', 'ripley_attributes', 'intercorp', 'intercorp_attributes', 'mercadolibre_attributes',
    'packageWidth', 'packageLength', 'packageHeight', 'packageWeight', 'falabella_category_id', 'mercadolibre_category_id'].map(claveDeAtributo));

/**
 * Guarda en el producto lo que el canal tenía. Devuelve si cambió algo.
 * Lo que ya tiene valor no se toca; la copia de referencia se guarda una sola vez, la primera que se importa, para que una
 * importación posterior no la reemplace por lo que Synkro mandó después.
 */
export function aplicarContenidoImportado(
    product: {
        aiDescription?: string | null; aiAttributes?: any; category?: string | null; aiKeywords?: string[] | null;
        packageWidth?: number | null; packageLength?: number | null; packageHeight?: number | null; packageWeight?: number | null;
    },
    canal: CanalDeImportacion,
    c: ContenidoDeCanal,
    ahora: Date = new Date(),
): boolean {
    // Si el canal no trae nada que importar no se guarda ni una copia vacía: no hay nada que comparar ni recuperar.
    if (!c.description && !c.shortDescription && !c.brand && !Object.keys(c.atributos).length && !c.medidas && !c.category && !c.tags?.length) return false;

    const attrs: Record<string, any> = { ...(product.aiAttributes || {}) };
    let cambio = false;

    const importado: Record<string, any> = { ...(attrs._importado ?? {}) };
    if (!importado[canal]) {
        importado[canal] = {
            name: c.name, description: c.description, brand: c.brand, attributes: c.atributos, importedAt: ahora.toISOString(),
            ...(c.shortDescription ? { shortDescription: c.shortDescription } : {}),
            ...(c.medidas ? { medidas: c.medidas } : {}),
            ...(c.category ? { category: c.category } : {}),
            ...(c.tags?.length ? { tags: c.tags } : {}),
        };
        attrs._importado = importado;
        cambio = true;
    }

    if (DESCRIPCION_COMO_TEXTO.includes(canal)) {
        // Una versión anterior dejaba la descripción de la tienda en la ficha HTML: si sigue tal cual, se libera.
        const copia = String(importado[canal]?.description ?? '').trim();
        const deOtro = Object.entries(importado).some(([k, i]: [string, any]) => !DESCRIPCION_COMO_TEXTO.includes(k as CanalDeImportacion) && texto(i?.description) === copia);
        if (copia && !deOtro && texto(attrs.descriptionHtml) === copia && !(attrs._ia ?? []).includes('descriptionHtml')) {
            delete attrs.descriptionHtml;
            cambio = true;
        }
        const plano = textoDeImportacion(c);
        if (plano && vacio(product.aiDescription)) { product.aiDescription = plano; cambio = true; }
    } else if (c.description) {
        if (pareceHtml(c.description)) {
            if (vacio(attrs.descriptionHtml)) { attrs.descriptionHtml = c.description; cambio = true; }
        } else if (vacio(product.aiDescription)) {
            product.aiDescription = c.description;
            cambio = true;
        }
    }

    if (c.brand && vacio(attrs.brand)) { attrs.brand = c.brand; cambio = true; }

    if (canal !== 'mercadolibre') {
        // Los atributos que vienen por nombre se leen desde la raíz; uno ya presente (aunque se escriba distinto) no se pisa.
        const presentes = new Set(Object.keys(attrs).filter((k) => !vacio(attrs[k])).map(claveDeAtributo));
        for (const [nombre, valor] of Object.entries(c.atributos)) {
            const clave = claveDeAtributo(nombre);
            if (presentes.has(clave) || nombre.startsWith('_') || RESERVADOS.has(clave)) continue;
            attrs[nombre] = valor;
            presentes.add(clave);
            cambio = true;
        }
    } else {
        const previos: Record<string, any> = { ...(attrs.mercadolibre_attributes ?? {}) };
        for (const [id, valor] of Object.entries(c.atributos)) {
            if (!vacio(previos[id])) continue;
            previos[id] = valor;
            cambio = true;
        }
        if (Object.keys(previos).length) attrs.mercadolibre_attributes = previos;
    }

    if (cambio) product.aiAttributes = attrs;

    for (const [campo, valor] of Object.entries(c.medidas ?? {})) {
        const k = campo as keyof MedidasDeCanal;
        if (product[k] === null || product[k] === undefined) { product[k] = valor; cambio = true; }
    }
    if (c.category && vacio(product.category)) { product.category = c.category.slice(0, 250); cambio = true; }
    if (c.tags?.length && !product.aiKeywords?.filter(Boolean).length) {
        // La columna separa por comas: una etiqueta con coma se partiría.
        product.aiKeywords = c.tags.map((t) => t.replace(/,/g, ' ').trim()).filter(Boolean).slice(0, 30);
        cambio = true;
    }
    return cambio;
}
