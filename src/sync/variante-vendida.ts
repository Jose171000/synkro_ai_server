/**
 * Qué variante es cada SKU vendido («Color: Blanco · Talla: 2 plazas»). Manda lo que el producto tiene como variante en Synkro; si no
 * está agrupado, se usa lo que el canal anotó en sus ventas (Falabella y Mercado Libre lo mandan en cada línea).
 */
import { textoDeValores } from './order-details';

const clave = (sku: unknown) => String(sku ?? '').trim().toLowerCase();

/** Falabella escribe «Size»; en la app se lee «Talla». */
const enCastellano = (texto: string) => texto.replace(/(^|·\s*)size\s*:/gi, '$1Talla:');

export function varianteDe(valores: Record<string, string> | null | undefined, deLaVenta?: string | null): string | null {
    const texto = textoDeValores(valores) ?? (String(deLaVenta ?? '').trim() || null);
    return texto ? enCastellano(texto) : null;
}

/** La variante anotada en la venta más reciente de cada SKU (en minúsculas). Si la consulta falla, no hay etiquetas: nada más se rompe. */
export async function variantesVendidas(
    repo: { query?: (sql: string, params: any[]) => Promise<any> },
    storeId: string,
    skus: (string | null | undefined)[],
): Promise<Map<string, string>> {
    const pedidos = [...new Set(skus.map(clave).filter(Boolean))];
    if (!pedidos.length || !repo.query) return new Map();
    try {
        const filas: { sku: string; variant: string }[] = await repo.query(
            `SELECT DISTINCT ON (LOWER(TRIM(it->>'sku'))) LOWER(TRIM(it->>'sku')) AS sku, it->>'variant' AS variant
               FROM marketplace_orders o,
                    jsonb_array_elements(CASE WHEN jsonb_typeof(o.items) = 'array' THEN o.items ELSE '[]'::jsonb END) it
              WHERE o."storeId" = $1
                AND LOWER(TRIM(it->>'sku')) = ANY($2)
                AND COALESCE(it->>'variant', '') <> ''
              ORDER BY LOWER(TRIM(it->>'sku')), o."orderDate" DESC`,
            [storeId, pedidos],
        );
        return new Map((filas ?? []).map((f) => [clave(f.sku), f.variant]));
    } catch (error: any) {
        console.warn(`[Ganadores] No se pudieron leer las variantes vendidas: ${error?.message}`);
        return new Map();
    }
}
