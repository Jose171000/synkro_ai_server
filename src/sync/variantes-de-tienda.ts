import { MAX_EJES, MAX_VARIANTES, claveDeCombinacion, normalizar } from '../products/variantes';
import { ChannelListingRow } from './channels/channel-types';
import { GrupoSinResolver, PlanDeGrupo } from './falabella/variantes-falabella';

/**
 * Agrupa las variaciones de una tienda web (WooCommerce, Shopify): las filas de un mismo producto de la tienda son un producto con
 * variantes. Los ejes y sus valores son los que la tienda ya tiene escritos; no se adivina nada: si no se pueden distinguir con
 * certeza, el producto queda sin agrupar y se explica por qué.
 */
export function planearGruposDeTienda(filas: ChannelListingRow[], prefijo: string): { grupos: PlanDeGrupo[]; sinResolver: GrupoSinResolver[] } {
    const porProducto = new Map<string, ChannelListingRow[]>();
    const vistos = new Set<string>();
    const todos = new Set(filas.map((f) => normalizar(f.sku)));
    for (const f of filas) {
        if (!f.variationId || vistos.has(normalizar(f.sku))) continue;
        vistos.add(normalizar(f.sku));
        porProducto.set(f.externalId, [...(porProducto.get(f.externalId) ?? []), f]);
    }

    const grupos: PlanDeGrupo[] = [];
    const sinResolver: GrupoSinResolver[] = [];
    const codigos = new Set<string>();
    for (const [externalId, miembros] of porProducto) {
        if (miembros.length < 2) continue; // una sola variación con SKU: producto suelto

        // El código del grupo es el SKU del producto en la tienda; si no tiene, o es también el de una variación, uno propio.
        const propio = String(miembros[0].parentSku ?? '').trim();
        let codigo = propio && !todos.has(normalizar(propio)) ? propio : `${prefijo}-${externalId}`;
        if (codigos.has(normalizar(codigo))) codigo = `${prefijo}-${externalId}`;
        codigos.add(normalizar(codigo));

        const rechazar = (motivo: string) => sinResolver.push({
            parentSku: codigo,
            skus: miembros.map((m) => m.sku),
            motivo,
            titulo: miembros[0].title,
            enlace: miembros[0].permalink,
            fichas: miembros.map((m) => ({ sku: m.sku, nombre: m.variation ? `${m.title} - ${m.variation}` : m.title, imagen: m.imageUrl })),
        });
        if (miembros.length > MAX_VARIANTES) { rechazar(`tiene más de ${MAX_VARIANTES} variaciones`); continue; }

        // Solo sirven de eje las opciones que TODAS las variaciones tienen escritas y que cambian entre ellas.
        const nombres = new Map<string, string>();
        for (const m of miembros) for (const n of Object.keys(m.opciones ?? {})) if (!nombres.has(normalizar(n))) nombres.set(normalizar(n), n);
        const valorDe = (m: ChannelListingRow, eje: string) =>
            String(Object.entries(m.opciones ?? {}).find(([k]) => normalizar(k) === normalizar(eje))?.[1] ?? '').trim().slice(0, 60);
        const ejes = [...nombres.values()]
            .filter((n) => miembros.every((m) => valorDe(m, n)))
            .map((name) => ({ name, values: [...new Map(miembros.map((m) => [normalizar(valorDe(m, name)), valorDe(m, name)])).values()] }))
            .filter((e) => e.values.length > 1);
        if (!ejes.length) { rechazar('en la tienda no está escrito en qué se diferencia cada variación (por ejemplo, «Cualquier talla»)'); continue; }
        if (ejes.length > MAX_EJES) { rechazar(`se diferencian en más de ${MAX_EJES} atributos`); continue; }

        const variants = miembros.map((m) => ({
            sellerSku: m.sku,
            values: Object.fromEntries(ejes.map((e) => [e.name, e.values.find((v) => normalizar(v) === normalizar(valorDe(m, e.name)))!])),
        }));
        if (new Set(variants.map((v) => claveDeCombinacion(v.values, ejes))).size !== variants.length) { rechazar('dos variaciones tienen la misma combinación de valores'); continue; }

        grupos.push({ parentSku: codigo, name: miembros[0].title.slice(0, 250), axes: ejes, variants, origen: 'atributos' });
    }
    return { grupos, sinResolver };
}
