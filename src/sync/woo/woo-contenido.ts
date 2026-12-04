import { ContenidoDeCanal } from '../contenido-importado';
import { medidasDe } from '../medidas-de-canal';

/** Lo que WooCommerce dice de un producto (o de una de sus variaciones) además del precio, el stock y las fotos. */

export interface UnidadesWoo { peso: string | null; largo: string | null }

const ENTIDADES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#039;': "'", '&#8211;': '–', '&nbsp;': ' ' };
/** Para nombres y valores sueltos (no para el HTML de la descripción). */
const limpio = (v: unknown) => String(v ?? '').replace(/&(amp|lt|gt|quot|#039|#8211|nbsp);/g, (e) => ENTIDADES[e]).trim();

/** Quita de la descripción lo que no es contenido: scripts, estilos, comentarios del editor y códigos de los maquetadores. */
export function descripcionLimpiaDeWoo(html: unknown): string {
    const salida = String(html ?? '')
        .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/\[\/?(vc_|et_pb_|fusion_|elementor|caption|gallery)[^\]]*\]/gi, '')
        .trim();
    // Solo etiquetas vacías («<p></p>») no es una descripción.
    const hayTexto = salida.replace(/<[^>]+>|&nbsp;|\s/g, '') !== '';
    return hayTexto || /<(img|video|iframe)\b/i.test(salida) ? salida : '';
}

const esMarca = (nombre: string) => /^(marca|brand)$/i.test(nombre.trim());

export function contenidoDeProductoWoo(producto: any, variacion: any | null, unidades: UnidadesWoo): ContenidoDeCanal {
    const corta = descripcionLimpiaDeWoo(producto?.short_description);
    const larga = descripcionLimpiaDeWoo(producto?.description) || descripcionLimpiaDeWoo(variacion?.description);

    const atributos: Record<string, string> = {};
    let marca = limpio(producto?.brands?.[0]?.name);
    const anotar = (nombre: string, valor: string) => {
        if (!nombre || !valor) return;
        if (esMarca(nombre)) { marca ||= valor; return; }
        atributos[nombre] = valor;
    };
    for (const a of Array.isArray(producto?.attributes) ? producto.attributes : []) {
        // En una variación, los atributos que la distinguen los da ella con SU valor.
        if (variacion && a?.variation) continue;
        anotar(limpio(a?.name), (Array.isArray(a?.options) ? a.options : []).map(limpio).filter(Boolean).join(', '));
    }
    for (const a of Array.isArray(variacion?.attributes) ? variacion.attributes : []) anotar(limpio(a?.name), limpio(a?.option));
    const codigo = limpio(variacion?.global_unique_id) || limpio(producto?.global_unique_id);
    if (codigo) atributos['EAN'] = codigo;

    // Una variación sin peso o medidas propios usa los del producto. Sin saber la unidad de la tienda no se importan.
    const de = (v: unknown, p: unknown) => limpio(v) || limpio(p);
    const medidas = medidasDe({
        weight: unidades.peso ? de(variacion?.weight, producto?.weight) : '',
        width: unidades.largo ? de(variacion?.dimensions?.width, producto?.dimensions?.width) : '',
        length: unidades.largo ? de(variacion?.dimensions?.length, producto?.dimensions?.length) : '',
        height: unidades.largo ? de(variacion?.dimensions?.height, producto?.dimensions?.height) : '',
    }, unidades);

    const categoria = (Array.isArray(producto?.categories) ? producto.categories : [])
        .map((c: any) => limpio(c?.name))
        .find((n: string) => n && !/^(uncategorized|sin categor[ií]a|sin categorizar)$/i.test(n));
    const tags: string[] = (Array.isArray(producto?.tags) ? producto.tags : []).map((t: any) => limpio(t?.name)).filter(Boolean);

    return {
        name: limpio(producto?.name),
        description: larga || corta,
        brand: marca,
        atributos,
        ...(larga && corta ? { shortDescription: corta } : {}),
        ...(Object.keys(medidas).length ? { medidas } : {}),
        ...(categoria ? { category: categoria } : {}),
        ...(tags.length ? { tags } : {}),
    };
}
