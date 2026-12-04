/** Peso y medidas del paquete tal como los entrega cada canal, llevados a las unidades de Synkro: kg y cm. */

export interface MedidasDeCanal {
    packageWeight?: number;
    packageWidth?: number;
    packageLength?: number;
    packageHeight?: number;
}

const A_KG: Record<string, number> = { kg: 1, g: 0.001, gr: 0.001, lb: 0.45359237, lbs: 0.45359237, oz: 0.028349523 };
const A_CM: Record<string, number> = { cm: 1, mm: 0.1, m: 100, in: 2.54, yd: 91.44 };

/** «500 g», «1,5 kg», 12 → número en la unidad indicada (o en la que trae escrita). Nulo si no se entiende. */
function convertir(valor: unknown, tabla: Record<string, number>, porDefecto: string | null): number | null {
    const m = String(valor ?? '').trim().replace(',', '.').match(/^([0-9]*\.?[0-9]+)\s*([a-z]+)?$/i);
    if (!m) return null;
    const unidad = (m[2] ?? porDefecto ?? '').toLowerCase();
    const factor = tabla[unidad];
    const n = Number(m[1]) * (factor ?? NaN);
    return Number.isFinite(n) && n > 0 ? n : null;
}

/** Las medidas son enteros de cm (se redondea hacia arriba, para no quedarse corto al calcular el envío). */
export function medidasDe(
    origen: { weight?: unknown; width?: unknown; length?: unknown; height?: unknown },
    unidades: { peso: string | null; largo: string | null },
): MedidasDeCanal {
    const salida: MedidasDeCanal = {};
    const peso = convertir(origen.weight, A_KG, unidades.peso);
    if (peso !== null) salida.packageWeight = Math.round(peso * 1000) / 1000;
    for (const [de, a] of [['width', 'packageWidth'], ['length', 'packageLength'], ['height', 'packageHeight']] as const) {
        const cm = convertir(origen[de], A_CM, unidades.largo);
        if (cm !== null) salida[a] = Math.max(1, Math.ceil(Math.round(cm * 100) / 100));
    }
    return salida;
}
