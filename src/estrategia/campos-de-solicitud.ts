/**
 * Qué datos lleva cada tipo de solicitud de una tienda gestionada. El formulario y el chat con IA llenan lo mismo: dos caminos, un
 * solo esquema (docs/modulo-gestion-estrategia.md, sección 5). Las de solo sincronización no tienen campos: son un título y un detalle.
 */
export type TipoDeCampo = 'texto' | 'texto_largo' | 'numero' | 'canales' | 'fotos' | 'fecha' | 'opciones';

export interface Campo {
    clave: string;
    etiqueta: string;
    tipo: TipoDeCampo;
    requerido: boolean;
    ayuda?: string;
    /** Solo «opciones». */
    opciones?: { valor: string; etiqueta: string }[];
    /** Solo «fotos»: cuántas hacen falta como mínimo. */
    minimo?: number;
}

/** Los canales que se pueden pedir; «web» agrupa la tienda propia (WooCommerce o Shopify). */
export const CANALES_DE_SOLICITUD = [
    { valor: 'falabella', etiqueta: 'Falabella' },
    { valor: 'mercadolibre', etiqueta: 'Mercado Libre' },
    { valor: 'ripley', etiqueta: 'Ripley' },
    { valor: 'web', etiqueta: 'Web' },
] as const;

const campo = (clave: string, etiqueta: string, tipo: TipoDeCampo, requerido: boolean, extra: Partial<Campo> = {}): Campo => ({ clave, etiqueta, tipo, requerido, ...extra });

export const CAMPOS_POR_TIPO: Record<string, Campo[]> = {
    crear_productos: [
        campo('nombre', 'Nombre del producto', 'texto', true),
        campo('material', 'Material', 'texto', true),
        campo('tallas', 'Tallas', 'texto', true, { ayuda: 'Ej. 36 a 40' }),
        campo('precio', 'Precio (S/)', 'numero', true),
        campo('sku', 'SKU', 'texto', true),
        campo('canales', 'Canales donde publicar', 'canales', true),
        campo('fotos', 'Fotos del producto', 'fotos', true, { minimo: 3, ayuda: 'Mínimo 3, con fondo blanco (JPG)' }),
        campo('notas', 'Notas para el equipo', 'texto_largo', false),
    ],
    contenido: [
        campo('que', 'Qué necesitas', 'texto_largo', true, { ayuda: 'Ej. 4 publicaciones de la colección de verano' }),
        campo('donde', 'Dónde se publica', 'texto', true, { ayuda: 'Instagram, Facebook, la web…' }),
        campo('fecha_entrega', 'Para cuándo', 'fecha', false),
        campo('referencias', 'Referencias o enlaces', 'texto_largo', false),
        campo('fotos', 'Fotos o material', 'fotos', false, { minimo: 0, ayuda: 'JPG' }),
    ],
    precios_promociones: [
        campo('productos', 'Qué productos', 'texto_largo', true, { ayuda: 'Nombres, SKUs o «toda la línea de verano»' }),
        campo('cambio', 'Qué cambia', 'texto', true, { ayuda: 'Ej. 10% menos, o nuevo precio S/ 99' }),
        campo('canales', 'En qué canales', 'canales', true),
        campo('desde', 'Desde', 'fecha', false),
        campo('hasta', 'Hasta', 'fecha', false),
    ],
    prender_apagar: [
        campo('productos', 'Qué productos', 'texto_largo', true),
        campo('accion', 'Qué hacer', 'opciones', true, { opciones: [{ valor: 'prender', etiqueta: 'Prender' }, { valor: 'apagar', etiqueta: 'Apagar' }] }),
        campo('canales', 'En qué canales', 'canales', true),
    ],
    otra: [
        campo('que', 'Qué necesitas', 'texto_largo', true),
        campo('notas', 'Notas para el equipo', 'texto_largo', false),
    ],
};

export const tieneEsquema = (tipo: string) => !!CAMPOS_POR_TIPO[tipo];

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const texto = (v: unknown, maximo: number) => (typeof v === 'string' ? v.replace(/[ \t]+/g, ' ').trim().slice(0, maximo) : '');

/** Las direcciones de fotos que valen (https, hasta 10); null si ninguna. */
export function fotosValidas(crudo: unknown): string[] | null {
    const lista = (Array.isArray(crudo) ? crudo : []).filter((u): u is string => typeof u === 'string' && /^https:\/\/[^\s]{5,500}$/.test(u)).slice(0, 10);
    return lista.length ? lista : null;
}

/** Los valores permitidos de un campo; null si lo que llegó no vale. */
function valorDe(c: Campo, crudo: unknown): unknown {
    switch (c.tipo) {
        case 'texto': return texto(crudo, 200) || null;
        case 'texto_largo': return texto(crudo, 2000) || null;
        case 'numero': {
            const n = typeof crudo === 'string' ? Number(crudo.replace(',', '.')) : Number(crudo);
            return Number.isFinite(n) && n >= 0 && n < 1e9 ? n : null;
        }
        case 'fecha': return typeof crudo === 'string' && FECHA.test(crudo) && !Number.isNaN(Date.parse(crudo)) ? crudo : null;
        case 'opciones': return c.opciones?.some((o) => o.valor === crudo) ? crudo : null;
        case 'canales': {
            const validos = new Set<string>(CANALES_DE_SOLICITUD.map((x) => x.valor));
            const lista = [...new Set((Array.isArray(crudo) ? crudo : []).map((x) => texto(x, 20).toLowerCase()).filter((x) => validos.has(x)))];
            return lista.length ? lista : null;
        }
        case 'fotos': return fotosValidas(crudo);
    }
}

export type DatosDeSolicitud = Record<string, unknown>;

/** Lo que llegó, reducido a los campos del tipo y con cada valor comprobado. Lo que no vale se quita. */
export function limpiarDatos(tipo: string, crudo: unknown): DatosDeSolicitud {
    const origen = crudo && typeof crudo === 'object' ? (crudo as Record<string, unknown>) : {};
    const datos: DatosDeSolicitud = {};
    for (const c of CAMPOS_POR_TIPO[tipo] ?? []) {
        const v = valorDe(c, origen[c.clave]);
        if (v !== null) datos[c.clave] = v;
    }
    return datos;
}

/** Los campos que todavía no están completos (los requeridos sin valor, y las fotos que no llegan al mínimo). */
export function camposQueFaltan(tipo: string, datos: DatosDeSolicitud): Campo[] {
    return (CAMPOS_POR_TIPO[tipo] ?? []).filter((c) => {
        if (c.tipo === 'fotos') return ((datos[c.clave] as string[] | undefined)?.length ?? 0) < (c.minimo ?? (c.requerido ? 1 : 0));
        return c.requerido && datos[c.clave] === undefined;
    });
}

const canalesTexto = (v: unknown) => (v as string[]).map((c) => CANALES_DE_SOLICITUD.find((x) => x.valor === c)?.etiqueta ?? c).join(', ');

/** Los datos escritos en líneas, para el detalle de la solicitud, el pendiente y el correo. */
export function describirDatos(tipo: string, datos: DatosDeSolicitud): string {
    const lineas = (CAMPOS_POR_TIPO[tipo] ?? [])
        .filter((c) => datos[c.clave] !== undefined)
        .map((c) => {
            const v = datos[c.clave];
            const texto = c.tipo === 'canales' ? canalesTexto(v) : c.tipo === 'fotos' ? (v as string[]).join('\n') : c.tipo === 'opciones' ? c.opciones?.find((o) => o.valor === v)?.etiqueta ?? String(v) : String(v);
            return c.tipo === 'fotos' ? `${c.etiqueta} (${(v as string[]).length}):\n${texto}` : `${c.etiqueta}: ${texto}`;
        });
    const faltan = camposQueFaltan(tipo, datos);
    if (faltan.length) lineas.push(`\nFalta por completar: ${faltan.map((c) => c.etiqueta).join(', ')}.`);
    return lineas.join('\n');
}

/** Un título corto para la solicitud, a partir de lo que se pidió. */
export function tituloDe(tipo: string, datos: DatosDeSolicitud, etiquetaDelTipo: string): string {
    const base = datos.nombre ?? datos.que ?? datos.productos ?? '';
    const resumen = typeof base === 'string' ? base.split('\n')[0].slice(0, 90) : '';
    return (resumen ? `${etiquetaDelTipo}: ${resumen}` : etiquetaDelTipo).slice(0, 160);
}

/** Cuántos campos hay, para mostrar «7 campos» junto a cada tipo. */
export const cantidadDeCampos = (tipo: string) => CAMPOS_POR_TIPO[tipo]?.length ?? 0;
