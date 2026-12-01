import { recortarTexto } from '../falabella/falabella-fields';
/**
 * Publicar productos nuevos en Ripley (Mirakl): validar lo que Ripley exige y armar el CSV de «Productos y ofertas» con las
 * columnas OFICIALES de la plantilla del portal (verificadas el 2026-11-10 con la plantilla de la categoría Loncheras).
 * Funciones puras, sin red ni base de datos: lo que se envía se puede revisar ANTES de mandar nada.
 */

/** Columnas fijas que van antes de los atributos propios de la categoría (así las trae la plantilla del portal). */
export const COLUMNAS_ANTES = [
    'categoria', 'sku_seller', 'nombre', 'ShortDescription', 'descripcion', 'marca', 'imagen', 'thumbnail',
    'imagen2', 'imagen3', 'imagen4', 'imagen5', 'imagen6', 'imagen7', 'imagen8', 'imagen9', 'imagen10',
    'variant_id', 'ean', 'largo_empaque', 'ancho_empaque', 'alto_empaque', 'peso_empaque',
    'uso_interno_r', 'is_displayable', 'uso_interno_op', 'keywords', 'info_ff',
];

/** Columnas de la oferta (precio y stock), después de los atributos. */
export const COLUMNAS_DESPUES = [
    'sku', 'product-id', 'product-id-type', 'description', 'internal-description', 'price', 'price-additional-info', 'quantity',
    'min-quantity-alert', 'state', 'available-start-date', 'available-end-date', 'logistic-class', 'discount-price',
    'discount-start-date', 'discount-end-date', 'leadtime-to-ship', 'update-delete',
];

/** Código del estado «nuevo» de una oferta en Ripley (documentado por Ripley: «state SIEMPRE debe ir el número 11»). */
export const ESTADO_NUEVO = '11';

export const MAX_NOMBRE = 125;
/** Ripley rechaza la fila con «2004|The 'ShortDescription' attribute must have a maximum of 180 characters». */
export const MAX_DESCRIPCION_CORTA = 180;
export const MAX_IMAGENES = 10;
export const MAX_SKU = 40;

/** Un campo de la categoría de Ripley que se valida y se escribe como columna. */
export interface CampoDeCategoria {
    name: string;
    label: string;
    required: boolean;
    /** Define la variante (color, talla…). */
    isVariant?: boolean;
}

export interface ProductoParaRipley {
    sku: string;
    categoria: { id: string; ruta: string } | null;
    nombre: string;
    descripcionCorta: string;
    /** La descripción completa: la ficha HTML general del producto (Ripley la acepta). */
    descripcion: string;
    marca: string;
    /** ¿La marca está en el catálogo aprobado de Ripley? (la comprueba quien arma el producto con la lista de 27.116) */
    marcaValida: boolean;
    imagenes: string[];
    precio: number | null;
    stock: number | null;
    /** Medidas y peso del paquete ya embalado (cm y kg): recomendadas por Ripley. */
    paquete?: { largo?: number | null; ancho?: number | null; alto?: number | null; peso?: number | null } | null;
    /** Valores de los atributos de la categoría por código (color_80, tipo_product…), ya llevados a las listas de Ripley. */
    atributos: Record<string, string>;
    /** Código común de las variantes que se publican juntas en UNA publicación; vacío si el producto va solo o separado. */
    varianteDe?: string | null;
    ean?: string | null;
    keywords?: string[];
    /** Al actualizar un producto que ya está en Ripley: las columnas de su oferta tal como están allá (precio, stock y descuento no cambian). */
    ofertaVigente?: Record<string, string> | null;
}

export interface ProblemasDePublicacion {
    /** Impiden enviar: Ripley lo rechazaría. */
    errores: string[];
    /** No impiden enviar, pero conviene saberlo. */
    avisos: string[];
}

const esUrlHttp = (u: string) => /^https?:\/\/\S+$/i.test(u);
const conExtensionDeImagen = (u: string) => /\.(jpe?g|png)(\?.*)?$/i.test(u);
const vacio = (v: unknown) => v === null || v === undefined || String(v).trim() === '';

/** La categoría tal como la pide la plantilla: «MALETERÍA, BOLSOS Y CARTERAS/LONCHERAS» (nuestra ruta usa «›»). */
export function rutaParaCsv(ruta: string): string {
    return String(ruta ?? '').split('›').map((t) => t.trim()).filter(Boolean).join('/');
}

/** Lo que Ripley rechazaría, y lo que conviene revisar, de un producto antes de enviarlo. */
export function validarProductoParaRipley(p: ProductoParaRipley, campos: CampoDeCategoria[]): ProblemasDePublicacion {
    const errores: string[] = [];
    const avisos: string[] = [];
    const sku = String(p.sku ?? '').trim();

    if (!sku) errores.push('Falta el SKU.');
    else if (sku.length > MAX_SKU) errores.push(`El SKU «${sku}» tiene más de ${MAX_SKU} caracteres.`);
    else if (sku.includes('/')) errores.push(`El SKU «${sku}» tiene el carácter «/», que Ripley no admite.`);

    if (!p.categoria?.id) errores.push('Falta la categoría de Ripley.');
    if (vacio(p.nombre)) errores.push('Falta el nombre para Ripley.');
    else if (String(p.nombre).length > MAX_NOMBRE) errores.push(`El nombre tiene ${String(p.nombre).length} caracteres: Ripley admite hasta ${MAX_NOMBRE}.`);
    if (vacio(p.descripcionCorta)) errores.push('Falta la descripción corta.');
    else if (String(p.descripcionCorta).trim().length > MAX_DESCRIPCION_CORTA) avisos.push(`La descripción corta pasa de ${MAX_DESCRIPCION_CORTA} caracteres: se enviará acortada.`);
    if (vacio(p.descripcion)) errores.push('Falta la descripción completa.');

    if (vacio(p.marca)) errores.push('Falta la marca.');
    else if (!p.marcaValida) errores.push(`La marca «${p.marca}» no está en el catálogo aprobado de Ripley: elige otra o usa GENÉRICO.`);

    const imagenes = (p.imagenes ?? []).filter((u) => !vacio(u));
    if (!imagenes.length) errores.push('Falta al menos una foto (la imagen principal y la miniatura son obligatorias).');
    for (const u of imagenes.slice(0, MAX_IMAGENES)) {
        if (!esUrlHttp(u)) errores.push(`La foto «${u.slice(0, 60)}» no es un enlace público (http/https).`);
    }
    if (imagenes.some((u) => esUrlHttp(u) && !conExtensionDeImagen(u))) {
        avisos.push('Algunos enlaces de fotos no terminan en .jpg o .png: Ripley podría rechazarlos. Si falla, las fotos se sirven desde Synkro.');
    }
    if (imagenes.length > MAX_IMAGENES) avisos.push(`Ripley admite ${MAX_IMAGENES} fotos: se enviarán las primeras ${MAX_IMAGENES}.`);

    if (p.precio === null || p.precio === undefined || !Number.isFinite(Number(p.precio)) || Number(p.precio) <= 0) errores.push('Falta un precio mayor que cero.');
    if (p.stock === null || p.stock === undefined || !Number.isInteger(Number(p.stock)) || Number(p.stock) < 0) errores.push('El stock debe ser un número entero, cero o mayor.');

    for (const c of campos.filter((x) => x.required)) {
        if (vacio(p.atributos?.[c.name])) errores.push(`Falta el dato obligatorio «${c.label}».`);
    }

    const paquete = p.paquete ?? {};
    const sinMedidas = (['largo', 'ancho', 'alto', 'peso'] as const).filter((k) => vacio(paquete[k]) || Number(paquete[k]) <= 0);
    if (sinMedidas.length) avisos.push('Faltan las medidas o el peso del paquete: Ripley los recomienda para calcular el envío.');
    return { errores, avisos };
}

/** Un valor listo para el CSV: texto sin saltos de línea sueltos que rompan columnas (se entrecomilla en `armarCsv`). */
const texto = (v: unknown) => (vacio(v) ? '' : String(v).trim());
const numero = (v: unknown) => (vacio(v) || !Number.isFinite(Number(v)) ? '' : String(Number(v)));

/** La fila del CSV de un producto: columnas fijas, atributos de la categoría y oferta. */
export function filaDeRipley(p: ProductoParaRipley, columnasDeAtributos: string[]): Record<string, string> {
    const imagenes = (p.imagenes ?? []).filter((u) => !vacio(u)).slice(0, MAX_IMAGENES);
    const fila: Record<string, string> = {
        // En el CSV enviado por API la categoría va como su CÓDIGO (R141100000000). Con la ruta en texto Ripley respondió
        // «1001|The category MALETERÍA BOLSOS Y CARTERAS/LONCHERAS is unknown». La plantilla de Excel muestra el texto, el CSV usa el código.
        categoria: texto(p.categoria?.id),
        sku_seller: texto(p.sku),
        nombre: texto(p.nombre).toLocaleUpperCase('es'),
        // Lo guardado antes con más largo se acorta al enviar, sin partir frases ni palabras.
        ShortDescription: recortarTexto(texto(p.descripcionCorta), MAX_DESCRIPCION_CORTA),
        descripcion: texto(p.descripcion),
        marca: texto(p.marca),
        imagen: imagenes[0] ?? '',
        thumbnail: imagenes[0] ?? '',
        variant_id: texto(p.varianteDe),
        ean: texto(p.ean),
        largo_empaque: numero(p.paquete?.largo),
        ancho_empaque: numero(p.paquete?.ancho),
        alto_empaque: numero(p.paquete?.alto),
        peso_empaque: numero(p.paquete?.peso),
        is_displayable: 'true',
        keywords: (p.keywords ?? []).map((k) => k.trim()).filter(Boolean).join(','),
        sku: texto(p.sku),
        'product-id': texto(p.sku),
        'product-id-type': 'SHOP_SKU',
        price: numero(p.precio),
        quantity: numero(p.stock),
        // En el CSV enviado por API el estado va como CÓDIGO (11 = nuevo): con la etiqueta «Nuevo» Ripley respondió
        // «The state of the product is unknown». La plantilla de Excel muestra la etiqueta, pero el CSV usa el número.
        state: ESTADO_NUEVO,
        'update-delete': 'UPDATE',
    };
    if (p.ofertaVigente) Object.assign(fila, p.ofertaVigente);
    imagenes.slice(1).forEach((u, i) => { fila[`imagen${i + 2}`] = u; });
    for (const codigo of columnasDeAtributos) fila[codigo] = texto(p.atributos?.[codigo]);
    return fila;
}

/** Los códigos de atributo de la categoría que van como columna (sin repetir las fijas). */
export function columnasDeAtributos(campos: { name: string }[]): string[] {
    const fijas = new Set([...COLUMNAS_ANTES, ...COLUMNAS_DESPUES]);
    return [...new Set(campos.map((c) => c.name))].filter((n) => !fijas.has(n));
}

const CELDA_RIESGOSA = /[;"\r\n]/;
const celda = (v: string) => (CELDA_RIESGOSA.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/**
 * Los motivos de rechazo de un reporte de errores de Ripley (OF03 / P47): el CSV repite cada fila rechazada y añade al final las
 * columnas `error-line` y `error-message`. Se devuelve «Línea 2: The state of the product is unknown».
 */
export function motivosDelReporte(csv: string, max = 10): string[] {
    const filas: string[][] = [];
    let fila: string[] = [];
    let celdaActual = '';
    let entreComillas = false;
    const texto = String(csv ?? '').replace(/^﻿/, '');
    for (let i = 0; i < texto.length; i++) {
        const c = texto[i];
        if (entreComillas) {
            if (c === '"') { if (texto[i + 1] === '"') { celdaActual += '"'; i++; } else entreComillas = false; } else celdaActual += c;
        } else if (c === '"') entreComillas = true;
        else if (c === ';') { fila.push(celdaActual); celdaActual = ''; }
        else if (c === '\n' || c === '\r') {
            if (c === '\r' && texto[i + 1] === '\n') i++;
            fila.push(celdaActual); celdaActual = '';
            if (fila.some((x) => x !== '')) filas.push(fila);
            fila = [];
        } else celdaActual += c;
    }
    if (celdaActual !== '' || fila.length) { fila.push(celdaActual); if (fila.some((x) => x !== '')) filas.push(fila); }
    if (!filas.length) return [];
    const cab = filas[0].map((x) => x.trim().toLowerCase());
    // El reporte de ofertas (OF03) usa «error-line» y «error-message»; el de productos (P47), «line number» y «errors».
    const iMensaje = cab.includes('error-message') ? cab.indexOf('error-message') : cab.indexOf('errors');
    const iLinea = cab.includes('error-line') ? cab.indexOf('error-line') : cab.indexOf('line number');
    if (iMensaje < 0) return [];
    // El reporte repite la fila rechazada: si trae el SKU se anota, para saber a qué producto de un envío con varios le pasó.
    const iSku = ['sku_seller', 'sku', 'shop-sku', 'offer-sku'].map((c) => cab.indexOf(c)).find((i) => i >= 0) ?? -1;
    return filas.slice(1)
        .map((f) => ({ linea: iLinea >= 0 ? f[iLinea] : '', sku: iSku >= 0 ? String(f[iSku] ?? '').trim() : '', mensaje: String(f[iMensaje] ?? '').trim() }))
        .filter((x) => x.mensaje)
        .slice(0, max)
        .map((x) => `${x.linea ? `Línea ${x.linea}` : ''}${x.sku ? ` (SKU ${x.sku})` : ''}${x.linea || x.sku ? ': ' : ''}${x.mensaje}`.trim().slice(0, 400));
}

/**
 * Cómo terminó UN producto dentro de un envío que puede llevar varios: si todos los errores dicen de qué SKU son y ninguno es el
 * suyo, el suyo salió bien. Si no se puede saber de quién son, se le atribuyen (para no darlo por bueno sin serlo).
 */
export function resumenParaSku(
    estado: { resumen: 'en-curso' | 'listo' | 'con-errores'; errores?: { ofertas?: string[]; productos?: string[] } } | null,
    sku: string,
): { resumen: 'en-curso' | 'listo' | 'con-errores' } | null {
    if (!estado || estado.resumen !== 'con-errores') return estado;
    const lineas = [...(estado.errores?.productos ?? []), ...(estado.errores?.ofertas ?? [])];
    const todasConSku = lineas.length > 0 && lineas.every((l) => l.includes('(SKU '));
    return todasConSku && !lineas.some((l) => l.includes(`(SKU ${sku})`)) ? { resumen: 'listo' } : estado;
}

/** El CSV completo: encabezado con los códigos de la plantilla, separador «;», UTF-8. Cada fila usa las mismas columnas. */
export function armarCsv(filas: Record<string, string>[], atributos: string[]): { csv: string; columnas: string[] } {
    const columnas = [...COLUMNAS_ANTES.slice(0, COLUMNAS_ANTES.length), ...atributos, ...COLUMNAS_DESPUES];
    const lineas = [columnas.join(';'), ...filas.map((f) => columnas.map((c) => celda(f[c] ?? '')).join(';'))];
    return { csv: `${lineas.join('\r\n')}\r\n`, columnas };
}

// ─────────────────────────────────────────────────────────────
// Evitar duplicados: un producto ya enviado a Ripley no se reenvía mientras esté pendiente ni cuando ya se procesó
// ─────────────────────────────────────────────────────────────

/** Lo que Synkro recuerda de un envío a Ripley (se guarda en el producto, en `aiAttributes.ripley_envio`). */
export interface EnvioARipley {
    importId: string | number;
    productImportId: string | number | null;
    /** ISO: cuándo se envió. */
    enviadoEn: string;
}

export type SituacionDeEnvio = 'libre' | 'pendiente' | 'procesado';

/** Pasadas estas horas sin poder comprobar el estado en Ripley, se deja volver a enviar (para no bloquear para siempre). */
export const HORAS_SIN_VERIFICAR = 24;

/**
 * ¿Se puede enviar de nuevo este producto? Un envío anterior bloquea mientras Ripley no haya terminado (pendiente de aprobación) y
 * también cuando ya lo procesó sin errores (ya existe: reenviarlo lo duplicaría). Solo se libera si Ripley lo rechazó con errores
 * (hay que corregir y reenviar) o si hace más de un día que no se puede comprobar.
 */
export function decidirReenvio(
    envio: EnvioARipley | null | undefined,
    estado: { resumen: 'en-curso' | 'listo' | 'con-errores' } | null,
    ahora: Date = new Date(),
): { bloqueado: boolean; situacion: SituacionDeEnvio; motivo: string | null } {
    if (!envio) return { bloqueado: false, situacion: 'libre', motivo: null };
    const numero = `importación ${envio.importId}`;
    if (estado?.resumen === 'con-errores') return { bloqueado: false, situacion: 'libre', motivo: null };
    if (estado?.resumen === 'listo') {
        return {
            bloqueado: true, situacion: 'procesado',
            motivo: `Este producto ya se envió a Ripley y se procesó sin errores (${numero}). No se vuelve a enviar para no duplicarlo; el stock y el precio se sincronizan aparte.`,
        };
    }
    if (estado?.resumen === 'en-curso') {
        return {
            bloqueado: true, situacion: 'pendiente',
            motivo: `Este producto ya se envió a Ripley (${numero}) y sigue pendiente de aprobación en el canal. Espera a que termine antes de volver a enviarlo, para no crear duplicados.`,
        };
    }
    // No se pudo comprobar: se da por pendiente durante un tiempo prudente.
    const horas = (ahora.getTime() - new Date(envio.enviadoEn).getTime()) / 3_600_000;
    if (Number.isFinite(horas) && horas < HORAS_SIN_VERIFICAR) {
        return {
            bloqueado: true, situacion: 'pendiente',
            motivo: `Este producto ya se envió a Ripley (${numero}) y no se pudo comprobar cómo terminó. Se considera pendiente: no se reenvía hasta confirmarlo, para no crear duplicados.`,
        };
    }
    return { bloqueado: false, situacion: 'libre', motivo: null };
}
