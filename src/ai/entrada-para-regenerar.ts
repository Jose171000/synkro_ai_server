import { descripcionEnTextoPlano } from '../sync/meli/descripcion-meli';
import { datosConocidos } from './datos-conocidos';

/** Lo que «Regenerar con IA» le entrega a la IA de un producto, además del nombre y las fotos. */

interface ProductoParaRegenerar {
    description?: string | null;
    aiDescription?: string | null;
    aiAttributes?: any;
    packageWidth?: number | null;
    packageLength?: number | null;
    packageHeight?: number | null;
    packageWeight?: number | null;
}

/** Las descripciones guardadas; si no hay ninguna, el texto de la ficha HTML (para no empezar de cero teniendo descripción). */
export function descripcionParaLaIA(p: ProductoParaRegenerar): string {
    const guardadas = [p.description, p.aiDescription].filter((t, i, todos) => t && todos.indexOf(t) === i).join('\n\n');
    return guardadas || descripcionEnTextoPlano(p.aiAttributes?.descriptionHtml);
}

/**
 * Atributos, marca, peso y medidas que el producto ya tiene. En un grupo se omite lo propio de cada variante (color y los ejes).
 * Las medidas que estimó la IA no se dan como confirmadas.
 */
export function datosParaRegenerar(p: ProductoParaRegenerar, ejesDelGrupo?: string[]): Record<string, string> {
    const attrs: Record<string, any> = p.aiAttributes ?? {};
    const medidas = attrs.estimated?.measures ? {} : {
        'Ancho del paquete (cm)': p.packageWidth, 'Largo del paquete (cm)': p.packageLength,
        'Alto del paquete (cm)': p.packageHeight, 'Peso del paquete (kg)': p.packageWeight,
    };
    const marca = String(attrs.brand ?? '').trim();
    const ejes = new Set((ejesDelGrupo ?? []).map((e) => e.trim().toLowerCase()));
    const propios = ejesDelGrupo ? Object.fromEntries(Object.entries(attrs).filter(([k]) => !ejes.has(k.trim().toLowerCase()))) : attrs;
    return datosConocidos(propios, {
        ...medidas,
        ...(marca && !/^gen[eé]ric[oa]$/i.test(marca) ? { Marca: marca } : {}),
        ...(!ejesDelGrupo && attrs.color ? { 'Color del producto': attrs.color } : {}),
    });
}
