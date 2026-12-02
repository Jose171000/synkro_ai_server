import { claseDeEje } from '../../products/compatibilidad-variantes';
/**
 * Campos que Falabella lista entre los atributos de una categoría pero que NO son datos del producto que
 * se completen a mano o con IA: los pone la plataforma por su cuenta, o son del sistema (identificadores,
 * impuestos, tipo de envío, variantes). Enviarlos puede hacer que Falabella rechace la ficha con
 * «… is/are not applicable to <categoría>».
 */
const LISTA_DE_SISTEMA = [
    // Los cubre la plataforma al publicar
    'name', 'brand', 'description', 'primary_category', 'seller_sku',
    'condition_type', 'package_width', 'package_length', 'package_height',
    'package_weight', 'variation', 'price', 'stock', 'status',
    // De sistema: no aplican a todas las categorías y no son datos del producto
    'parent_sku', 'tax_class', 'shipment_type', 'product_id', 'shop_sku',
    'sale_price', 'sale_start_date', 'sale_end_date', 'quantity', 'product_group', 'operator_code',
];

/** Nombre normalizado de un atributo, para compararlo sin importar mayúsculas, guiones o guiones bajos. */
export const claveDeAtributo = (nombre: string) => String(nombre ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const CLAVES_DE_SISTEMA = new Set(LISTA_DE_SISTEMA.map(claveDeAtributo));

/**
 * Los datos comerciales (precio, precio de oferta, stock y las fechas de la oferta) los fija Synkro desde lo que digitó el
 * cliente: ni la IA ni la ficha del canal deben generarlos. Falabella los lista entre los atributos de algunas categorías
 * («Precio (Falabella)», «Stock (Falabella)»…) con nombres distintos según la categoría, así que se reconocen por nombre y por etiqueta.
 */
const COMERCIAL_POR_NOMBRE = /price|stock|specialfrom|specialto|salestart|saleend|saledate/;
const COMERCIAL_POR_ETIQUETA = [/\(falabella\).*(precio|stock|oferta|descuento|cantidad)|(precio|stock|oferta|descuento|cantidad).*\(falabella\)/, /fecha .*(oferta|precio)/];

const sinTildes = (t: string) => String(t ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/**
 * Los nombres de los atributos llegan escritos de varias formas según la categoría («tax_class», «TaxClass»,
 * «taxclass»…): la comparación ignora mayúsculas, guiones y guiones bajos.
 */
class ConjuntoDeSistema extends Set<string> {
    has(nombre: string): boolean {
        const clave = claveDeAtributo(nombre);
        return CLAVES_DE_SISTEMA.has(clave) || COMERCIAL_POR_NOMBRE.test(clave);
    }
}

export const ATRIBUTOS_DE_SISTEMA: Set<string> = new ConjuntoDeSistema(LISTA_DE_SISTEMA);

/** Un atributo de categoría que NO se completa con IA ni se manda como dato del producto: de sistema, o precio, oferta o stock. */
export function esAtributoDeSistema(a: { name?: string; feedName?: string; label?: string }): boolean {
    if (ATRIBUTOS_DE_SISTEMA.has(String(a?.name ?? '')) || ATRIBUTOS_DE_SISTEMA.has(String(a?.feedName ?? ''))) return true;
    const etiqueta = sinTildes(a?.label ?? '');
    return !!etiqueta && COMERCIAL_POR_ETIQUETA.some((r) => r.test(etiqueta));
}

/**
 * Atributos que Falabella respondió que «no aplican» a la categoría de este producto. Se guardan en el
 * propio producto para no volver a enviarlos en el siguiente intento.
 */
export function atributosQueNoAplican(aiAttributes: Record<string, any> | null | undefined): Set<string> {
    const lista = (aiAttributes as any)?._noAplica;
    return new Set(Array.isArray(lista) ? lista.map(claveDeAtributo) : []);
}

/** De «0: ParentSku, TaxClass, ShipmentType is/are not applicable to Bebés» → ['ParentSku','TaxClass','ShipmentType']. */
export function leerAtributosNoAplicables(mensaje: string | null | undefined): string[] {
    const m = String(mensaje ?? '').match(/(?:\d+:\s*)?(.+?)\s+is\/are not applicable/i);
    if (!m) return [];
    return m[1].split(',').map((t) => t.trim()).filter(Boolean);
}

/**
 * Los campos que definen la variación de una ficha («ColorVariant», «TamanoCamaVariant»…). Una categoría que los trae admite
 * variantes (varias fichas bajo un mismo ParentSku); una que no los trae no las admite y cada variante va como producto suelto.
 */
export function camposDeVariacion<T extends { feedName?: string; name?: string }>(atributos: T[] | null | undefined): T[] {
    return (atributos ?? []).filter((a) => /variant$/i.test(String(a?.feedName ?? a?.name ?? '')));
}

export function categoriaAdmiteVariantes(atributos: { feedName?: string; name?: string }[] | null | undefined): boolean {
    return camposDeVariacion(atributos).length > 0;
}

/**
 * Ropa y calzado no traen campos «…Variant»: varían por «talla» (o «size») y «color». Es probable que admitan variantes,
 * pero no está comprobado con Falabella, así que solo se informa (no cambia cómo se publica).
 */
export function variacionPorTallaYColor(atributos: { feedName?: string; name?: string }[] | null | undefined): boolean {
    const claves = (atributos ?? []).map((a) => claveDeAtributo(String(a?.name ?? a?.feedName ?? '')));
    return claves.includes('color') && (claves.includes('talla') || claves.includes('size'));
}

/** ¿Falabella pide un número en este campo? (su tipo de entrada es «numberfield», «numeric»…) */
export function esCampoNumerico(inputType: string | null | undefined): boolean {
    return /number|numeric|integer|decimal/i.test(String(inputType ?? ''));
}

/**
 * El primer número de un texto, sin unidades ni palabras: «3000 hilos» → «3000», «1,5 kg» → «1.5».
 * Un entero se devuelve sin decimales. Sin ningún número devuelve undefined.
 */
export function soloElNumero(texto: string | null | undefined): string | undefined {
    const m = String(texto ?? '').match(/-?\d+(?:[.,]\d+)?/);
    if (!m) return undefined;
    const n = Number(m[0].replace(',', '.'));
    return Number.isFinite(n) ? String(n) : undefined;
}

/** Falabella devuelve sus mensajes con entidades HTML («&#039;»): se pasan a texto normal para mostrarlos y analizarlos. */
export function decodificarEntidades(texto: string | null | undefined): string {
    return String(texto ?? '')
        .replace(/&#0*39;|&apos;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

/** De «3: Field 'TamanoCamaVariant' cannot be empty» → ['TamanoCamaVariant']: datos que Falabella exige aunque su ficha de la categoría no los marque obligatorios. */
export function leerAtributosVacios(mensaje: string | null | undefined): string[] {
    const salida: string[] = [];
    const re = /Field\s+'([^']+)'\s+cannot be empty/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(decodificarEntidades(mensaje))) !== null) salida.push(m[1]);
    return salida;
}

/** Atributos que Falabella ya rechazó por vacíos en este producto: desde entonces se tratan como obligatorios. */
export function atributosObligatoriosAprendidos(aiAttributes: Record<string, any> | null | undefined): Set<string> {
    const lista = (aiAttributes as any)?._obligatorios;
    return new Set(Array.isArray(lista) ? lista.map(claveDeAtributo) : []);
}

/**
 * Falabella no admite más de 172 caracteres en un atributo de texto («'…' is more than 172 characters long»), salvo en las
 * descripciones. Si declara un máximo menor, o ya rechazó este producto con uno menor, manda ese. Las listas cerradas y los
 * números no se recortan.
 */
export const MAX_TEXTO_FALABELLA = 172;

/** Máximo de caracteres de un atributo; undefined si no se debe recortar (descripciones, listas, números). */
export function limiteDeLongitud(
    atributo: { name?: string; feedName?: string; label?: string; inputType?: string; maxLength?: number; options?: string[] },
    aiAttributes: Record<string, any> | null | undefined,
): number | undefined {
    const claves = [atributo.name, atributo.feedName, atributo.label].map(x => claveDeAtributo(x ?? '')).filter(Boolean);
    const aprendidos = (aiAttributes as any)?._maxLen as Record<string, number> | undefined;
    const aprendido = claves.map(c => Number(aprendidos?.[c])).find(n => n > 0);
    const libre = !atributo.options?.length && !esCampoNumerico(atributo.inputType) && !claves.some(c => /descripcion|description/.test(c));
    if (!libre) return aprendido;
    return Math.min(MAX_TEXTO_FALABELLA, aprendido ?? MAX_TEXTO_FALABELLA, Number(atributo.maxLength) > 0 ? Number(atributo.maxLength) : MAX_TEXTO_FALABELLA);
}

/** De «0: 'Set de…' is more than 172 characters long» → [{ valor: 'Set de…', max: 172 }]. */
export function leerLimitesDeLongitud(mensaje: string | null | undefined): { valor: string; max: number }[] {
    const salida: { valor: string; max: number }[] = [];
    const re = /'([\s\S]+?)'\s+is more than\s+(\d+)\s+characters long/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(String(mensaje ?? ''))) !== null) salida.push({ valor: m[1], max: Number(m[2]) });
    return salida;
}

/**
 * Acorta un texto al máximo sin partir una palabra ni dejar un paréntesis abierto: corta en la última coma o espacio,
 * quita conectores sueltos al final y cierra el paréntesis si hace falta.
 */
export function recortarTexto(texto: string, max: number): string {
    let t = String(texto ?? '').trim();
    if (t.length <= max) return t;
    // En un texto de varias frases es mejor quedarse con las frases completas que caben que cortar una a la mitad.
    const frases = t.slice(0, max + 1).match(/^[\s\S]*[.!?](?=\s)/)?.[0];
    if (frases && frases.length >= max * 0.5) return frases;
    for (let tope = max; tope > 0; tope--) {
        let c = t.slice(0, tope);
        // Si no cortamos justo en un límite de palabra, se vuelve a la última coma o espacio.
        if (/\S/.test(t[tope] ?? '') && /\S/.test(c[c.length - 1])) {
            const corte = Math.max(c.lastIndexOf(','), c.lastIndexOf(' '));
            if (corte > max * 0.4) c = c.slice(0, corte);
        }
        c = c.replace(/[\s,;:\-–(]+$/, '').replace(/\s+(y|e|o|u|de|del|con|para|la|el|los|las|un|una)$/i, '').replace(/[\s,;:\-–(]+$/, '');
        const abiertos = (c.match(/\(/g) ?? []).length - (c.match(/\)/g) ?? []).length;
        if (abiertos > 0) c += ')'.repeat(abiertos);
        if (c.length <= max) return c;
    }
    return t.slice(0, max);
}

/**
 * ¿El rechazo de Falabella significa que la categoría no corresponde al producto? Lo delatan las reglas propias de una
 * categoría que el producto incumple por mucho («el peso debe estar entre 9 kg y 27 kg para esta categoría»).
 */
/**
 * Falabella no deja a ESTA cuenta usar la categoría («Provided category is not visible»). No es que no corresponda al producto: otras
 * tiendas pueden usarla.
 */
export function esCategoriaNoHabilitada(mensaje: string | null | undefined): boolean {
    return /category is not visible|categor[ií]a[^.]{0,40}no (es|est[aá]) visible/i.test(String(mensaje ?? ''));
}

/** Lo que ve la persona en ese caso: nada de la restricción, solo qué hacer. */
export const AVISO_CATEGORIA_A_CAMBIAR = 'La categoría de este producto necesita cambiarse: pulsa «Publicar» de nuevo y se elegirá otra.';

/** Rechazo de una categoría en la que la tienda ya publica: la decide el equipo antes de cambiarla. */
export const AVISO_CATEGORIA_EN_REVISION = 'La categoría de este producto está en revisión por el equipo de Synkro.';

export function esCategoriaEquivocada(mensaje: string | null | undefined): boolean {
    const m = String(mensaje ?? '');
    if (!/categor/i.test(m)) return false;
    return /(entre|between)\s+[\d.,]+\s*(kg|g|cm|mm|m|l)\b/i.test(m)
        || /(no (corresponde|pertenece|es v[aá]lid[oa])|does not belong|not allowed|no permitid)/i.test(m);
}

/**
 * Los ejes de TAMAÑO del grupo (tamaño de cama, plazas, medida) que la categoría de Falabella NO admite como variación (cuando solo varía el color básico).
 * Falabella guarda esos datos una sola vez por familia: si dos tamaños comparten familia, uno de los dos queda con el dato del otro.
 * Por eso cada valor de esos ejes sale como una familia propia (su propio ParentSku), con sus colores dentro.
 * Una categoría sin variantes (cada ficha suelta) no separa nada. Un eje con un solo valor no distingue fichas: tampoco.
 */
export function ejesQueSeparanFamilias(
    ejes: { name: string; values: string[] }[] | null | undefined,
    atributos: { feedName?: string; name?: string; label?: string }[] | null | undefined,
): string[] {
    const campos = camposDeVariacion(atributos);
    const aceptadas: string[] = campos.length
        ? campos.map((c) => claseDeEje((c as any).label || c.name || c.feedName))
        : variacionPorTallaYColor(atributos) ? ['color', 'talla'] : [];
    if (!aceptadas.length) return [];
    return (ejes ?? [])
        .filter((e) => e?.name && new Set((e.values ?? []).map((v) => String(v).trim().toLowerCase())).size > 1)
        .filter((e) => ['tamano', 'plazas', 'plaza', 'medida', 'medidas'].includes(claseDeEje(e.name)))
        .filter((e) => !aceptadas.includes(claseDeEje(e.name)))
        .map((e) => e.name);
}

/** «1.5 plazas» → «15PLAZAS»: la parte del código padre que distingue a la familia de un tamaño. */
export function sufijoDeFamilia(etiqueta: string): string {
    return String(etiqueta ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 14);
}
