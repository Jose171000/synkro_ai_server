/**
 * Relacionar los productos de Intercorp con los de Synkro antes de importarlos. Intercorp no tiene SKU del vendedor ni variantes:
 * solo un UPC por producto. Para que el stock se sincronice con los demás canales, cada producto de Intercorp tiene que enlazarse al
 * producto de Synkro que ya existe (su SKU). Aquí se sugiere el más probable; la persona confirma, cambia o descarta.
 * Todo es lógica pura (sin red ni base de datos), para poder probarla.
 */

export interface ProductoDeCatalogo {
    id: string;
    sku: string;
    name: string;
    /** Valores de variante («Color» → «Beige»): cuentan como parte del nombre. */
    variantValues?: Record<string, string> | null;
    price?: number | null;
    imageUrl?: string | null;
    ean?: string | null;
    gtin?: string | null;
    /** El color guardado en los atributos del producto (p. ej. aiAttributes.Color), si lo tiene. */
    color?: string | null;
}

export interface ProductoDeIntercorp {
    externalId: string;
    upc: string;
    title: string;
    price?: number | null;
}

export interface Sugerencia {
    productId: string;
    sku: string;
    nombre: string;
    imagen: string | null;
    precio: number | null;
    /** 0 a 1. */
    puntaje: number;
    /** Por qué se sugiere, en palabras: «Mismo código», «Mismo modelo (SMS-I550SC)», «Nombre parecido». */
    motivo: string;
}

/** Desde este puntaje la sugerencia queda elegida sola (si no hay otra casi igual de buena). */
export const PUNTAJE_SEGURO = 0.6;
const MAX_SUGERENCIAS = 3;

const VACIAS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'para', 'con', 'sin', 'y', 'e', 'en', 'por', 'a', 'al', 'un', 'una', 'x', 'the', 'and', 'with', 'for', 'of', 'pack', 'unidad', 'unidades', 'und', 'un.']);
const COLORES = new Set(['negro', 'blanco', 'rojo', 'azul', 'verde', 'amarillo', 'rosado', 'rosa', 'morado', 'lila', 'gris', 'beige', 'celeste', 'naranja', 'marron', 'plateado', 'plata', 'dorado', 'crema', 'fucsia', 'turquesa', 'transparente', 'black', 'white', 'red', 'blue', 'green', 'pink', 'grey', 'gray', 'purple']);

const sinTildes = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Palabras de un nombre, en minúscula y sin tildes. */
export function palabrasDe(texto: string): string[] {
    return sinTildes(String(texto ?? '').toLowerCase())
        .split(/[^a-z0-9ñ]+/)
        .filter((p) => p.length >= 2 && !VACIAS.has(p));
}

/**
 * Códigos de modelo de un nombre («SMS-i550SC» → «smsi550sc», «i550sc»; «X1000» → «x1000»): mezclan letras y números y casi nunca se
 * repiten entre productos distintos. Los números solos (5.3, 500) no cuentan: son medidas.
 */
export function codigosDe(texto: string): Set<string> {
    const salida = new Set<string>();
    const limpio = sinTildes(String(texto ?? '').toLowerCase());
    for (const trozo of limpio.split(/\s+/)) {
        const compacto = trozo.replace(/[^a-z0-9]/g, '');
        if (compacto.length >= 4 && /[a-z]/.test(compacto) && /\d/.test(compacto)) salida.add(compacto);
        for (const parte of trozo.split(/[^a-z0-9]+/)) {
            if (parte.length >= 3 && /[a-z]/.test(parte) && /\d/.test(parte)) salida.add(parte);
        }
    }
    return salida;
}

const coloresDe = (palabras: string[]) => new Set(palabras.filter((p) => COLORES.has(p)).map((p) => (p === 'rosa' ? 'rosado' : p === 'plata' ? 'plateado' : p)));

function nombreCompleto(p: ProductoDeCatalogo): string {
    const valores = Object.values(p.variantValues ?? {}).filter(Boolean).join(' ');
    return `${p.name ?? ''} ${valores} ${p.color ?? ''}`.trim();
}

/**
 * El color del producto de Intercorp: la palabra de color del título y, si va pegada, la que sigue («Verde Claro»).
 * Devuelve las iniciales («VC») para compararlas con el final del SKU.
 */
function inicialesDelColor(titulo: string): string | null {
    const palabras = palabrasDe(titulo);
    for (let i = palabras.length - 1; i >= 0; i--) {
        if (!COLORES.has(palabras[i])) continue;
        const siguiente = palabras[i + 1];
        const tono = siguiente && /^(claro|oscuro|pastel|palido|metalico|mate)$/.test(siguiente) ? siguiente : '';
        return (palabras[i][0] + (tono ? tono[0] : '')).toUpperCase();
    }
    return null;
}

/** La terminación del SKU que suele marcar la variante («230020112-M» → «M»; «AUD-550-BG» → «BG»). Solo letras, 1 a 3. */
function sufijoDeSku(sku: string): string | null {
    const m = String(sku ?? '').trim().match(/[-_ ]([A-Za-z]{1,3})$/);
    return m ? m[1].toUpperCase() : null;
}

/** Qué tan probable es que el producto de Synkro sea el de Intercorp (0 a 1), y por qué. */
export function puntuar(origen: ProductoDeIntercorp, candidato: ProductoDeCatalogo): { puntaje: number; motivo: string } {
    const upc = String(origen.upc ?? '').trim();
    if (upc && [candidato.ean, candidato.gtin, candidato.sku].some((c) => String(c ?? '').trim() === upc)) {
        return { puntaje: 1, motivo: 'Mismo código (UPC/EAN)' };
    }
    const nombre = nombreCompleto(candidato);
    const a = new Set(palabrasDe(origen.title));
    const b = new Set(palabrasDe(nombre));
    if (!a.size || !b.size) return { puntaje: 0, motivo: '' };
    let comunes = 0;
    for (const p of a) if (b.has(p)) comunes++;
    let puntaje = (2 * comunes) / (a.size + b.size);
    let motivo = comunes ? 'Nombre parecido' : '';

    const codigosA = codigosDe(origen.title);
    const codigosB = codigosDe(nombre);
    const modelo = [...codigosA].find((c) => codigosB.has(c));
    if (modelo) {
        puntaje += 0.4;
        motivo = `Mismo modelo (${modelo.toUpperCase()})`;
    } else if (codigosA.size && codigosB.size) {
        // Los dos traen modelo y no coincide: casi seguro es otro producto.
        puntaje -= 0.4;
    }

    // El color separa variantes del mismo producto: «Beige» no es el «Negro».
    const coloresA = coloresDe([...a]);
    const coloresB = coloresDe([...b]);
    if (coloresA.size && coloresB.size) {
        const mismo = [...coloresA].some((c) => coloresB.has(c));
        puntaje += mismo ? 0.1 : -0.35;
    } else if (coloresA.size) {
        // El producto de Synkro no dice su color en ningún lado: muchas tiendas lo marcan con la letra final del SKU
        // («230020112-A» = Azul). Si coincide con la inicial del color de Intercorp, suma; si es otra letra, resta.
        const iniciales = inicialesDelColor(origen.title);
        const sufijo = sufijoDeSku(candidato.sku);
        if (iniciales && sufijo) {
            if (sufijo === iniciales || (sufijo.length === 1 && sufijo === iniciales[0])) {
                puntaje += 0.15;
                if (!modelo) motivo = 'Nombre parecido y color por la letra del SKU';
            } else puntaje -= 0.25;
        }
    }

    const pa = Number(origen.price);
    const pb = Number(candidato.price);
    if (pa > 0 && pb > 0) {
        const diferencia = Math.abs(pa - pb) / Math.max(pa, pb);
        if (diferencia <= 0.15) puntaje += 0.05;
        else if (diferencia >= 0.6) puntaje -= 0.1;
    }
    return { puntaje: Math.max(0, Math.min(0.99, Math.round(puntaje * 100) / 100)), motivo };
}

/** Índice de palabras → productos, para no comparar cada producto de Intercorp con todo el catálogo. */
export function indexar(catalogo: ProductoDeCatalogo[]) {
    const porPalabra = new Map<string, number[]>();
    const porCodigo = new Map<string, number[]>();
    catalogo.forEach((p, i) => {
        for (const palabra of new Set(palabrasDe(nombreCompleto(p)))) porPalabra.set(palabra, [...(porPalabra.get(palabra) ?? []), i]);
        for (const c of [p.ean, p.gtin, p.sku].map((x) => String(x ?? '').trim()).filter(Boolean)) porCodigo.set(c, [...(porCodigo.get(c) ?? []), i]);
    });
    return { catalogo, porPalabra, porCodigo };
}

/** Las mejores sugerencias para un producto de Intercorp, de la más a la menos probable. */
export function sugerir(origen: ProductoDeIntercorp, indice: ReturnType<typeof indexar>, excluir: Set<string> = new Set()): Sugerencia[] {
    const candidatos = new Set<number>(indice.porCodigo.get(String(origen.upc ?? '').trim()) ?? []);
    for (const palabra of new Set(palabrasDe(origen.title))) for (const i of indice.porPalabra.get(palabra) ?? []) candidatos.add(i);
    const salida: Sugerencia[] = [];
    for (const i of candidatos) {
        const p = indice.catalogo[i];
        if (excluir.has(p.id)) continue;
        const { puntaje, motivo } = puntuar(origen, p);
        if (puntaje <= 0) continue;
        salida.push({
            productId: p.id,
            sku: p.sku,
            nombre: nombreCompleto(p).slice(0, 200),
            imagen: p.imageUrl ?? null,
            precio: p.price != null ? Number(p.price) : null,
            puntaje,
            motivo,
        });
    }
    return salida.sort((x, y) => y.puntaje - x.puntaje || x.sku.localeCompare(y.sku)).slice(0, MAX_SUGERENCIAS);
}

/**
 * Qué sugerencia queda elegida sola en cada producto de Intercorp: la primera si es segura (puntaje alto y claramente mejor que la
 * segunda). Un mismo producto de Synkro no se elige para dos de Intercorp: gana el de puntaje más alto y el otro queda por decidir.
 */
export function elegirSolas(sugerencias: Map<string, Sugerencia[]>): Map<string, string> {
    const propuestas = [...sugerencias.entries()]
        .map(([externalId, lista]) => ({ externalId, mejor: lista[0], segunda: lista[1] }))
        .filter(({ mejor, segunda }) => mejor && (mejor.puntaje === 1 || (mejor.puntaje >= PUNTAJE_SEGURO && (!segunda || mejor.puntaje - segunda.puntaje >= 0.1))))
        .sort((x, y) => y.mejor.puntaje - x.mejor.puntaje);
    const usados = new Set<string>();
    const elegidas = new Map<string, string>();
    for (const { externalId, mejor } of propuestas) {
        if (usados.has(mejor.productId)) continue;
        usados.add(mejor.productId);
        elegidas.set(externalId, mejor.sku);
    }
    return elegidas;
}

// ── Plantilla ─────────────────────────────────────────────────────────────

export type AccionDeRelacion = 'enlazar' | 'crear' | 'omitir';

export interface RelacionElegida {
    /** Id del producto en Intercorp. */
    externalId: string;
    accion: AccionDeRelacion;
    /** SKU de Synkro (enlazar) o el SKU del producto nuevo (crear; vacío = el UPC). */
    sku?: string | null;
}

export const COLUMNAS_DE_PLANTILLA = ['upc', 'producto_intercorp', 'id_intercorp', 'precio_intercorp', 'sku_synkro', 'producto_synkro_sugerido', 'accion'] as const;
export const ACCIONES_DE_PLANTILLA: Record<string, AccionDeRelacion> = {
    'enlazar': 'enlazar',
    'crear nuevo': 'crear',
    'no importar': 'omitir',
};

const textoDeCelda = (v: unknown) => (v === undefined || v === null ? '' : String(v).trim());
const clave = (t: string) => sinTildes(t.toLowerCase()).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/**
 * Lee las filas de la plantilla. Cada fila se reconoce por su UPC (o por el id de Intercorp). La acción se deduce si falta:
 * con SKU de Synkro → enlazar; sin SKU → queda sin decidir (no se devuelve).
 */
export function relacionesDePlantilla(
    filas: Record<string, unknown>[],
    productos: ProductoDeIntercorp[],
): { relaciones: RelacionElegida[]; errores: string[] } {
    const porUpc = new Map(productos.map((p) => [p.upc, p]));
    const porId = new Map(productos.map((p) => [p.externalId, p]));
    const relaciones: RelacionElegida[] = [];
    const errores: string[] = [];
    const vistos = new Set<string>();
    filas.forEach((cruda, i) => {
        const f: Record<string, string> = {};
        for (const [k, v] of Object.entries(cruda)) f[clave(k)] = textoDeCelda(v);
        const n = i + 2;
        const producto = porUpc.get(f.upc) ?? porId.get(f.id_intercorp);
        if (!producto) {
            if (f.upc || f.id_intercorp) errores.push(`Fila ${n}: el UPC ${f.upc || f.id_intercorp} no es de un producto de esta cuenta de Intercorp.`);
            return;
        }
        if (vistos.has(producto.externalId)) { errores.push(`Fila ${n}: el UPC ${producto.upc} está repetido; se usa la primera fila.`); return; }
        const textoAccion = clave(f.accion ?? '').replace(/_/g, ' ');
        const accion = ACCIONES_DE_PLANTILLA[textoAccion] ?? (textoAccion ? null : f.sku_synkro ? 'enlazar' : null);
        if (textoAccion && !accion) { errores.push(`Fila ${n}: la acción «${f.accion}» no existe. Usa Enlazar, Crear nuevo o No importar.`); return; }
        if (!accion) return; // sin decidir
        if (accion === 'enlazar' && !f.sku_synkro) { errores.push(`Fila ${n}: para enlazar falta el SKU de Synkro (UPC ${producto.upc}).`); return; }
        vistos.add(producto.externalId);
        relaciones.push({ externalId: producto.externalId, accion, sku: accion === 'omitir' ? null : f.sku_synkro || null });
    });
    return { relaciones, errores };
}
