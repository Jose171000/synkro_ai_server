import { calcularDescuento } from '../sync/descuento-general';

/**
 * Tareas de la IA sobre los productos de una tienda (docs/modulo-gestion-estrategia.md, sección 5b). Aquí está la parte que no
 * toca nada: dado un producto y lo que se pide, qué pasaría. Las reglas de dónde se guarda y dónde espera aprobación son las
 * mismas del MCP (docs/mcp.md): lo que no está en ningún canal se guarda al momento; lo publicado queda pendiente en
 * Marketplaces → Revisión; pausar y reanudar actúan al momento.
 */
export const ACCIONES = ['precio', 'descuento', 'stock', 'renombrar', 'contenido', 'apagar', 'prender'] as const;
export type AccionDeIa = (typeof ACCIONES)[number];

export const ETIQUETA_DE_ACCION: Record<AccionDeIa, string> = {
    precio: 'Cambiar precios',
    descuento: 'Precios con descuento',
    stock: 'Cambiar stock',
    renombrar: 'Cambiar nombres',
    contenido: 'Completar con IA',
    apagar: 'Apagar productos',
    prender: 'Prender productos',
};

/** Los topes de una tarea. Son del mockup y se pueden mover aquí, en un solo lugar. */
export const LIMITES = {
    productosPorTarea: 200,
    /** Un descuento más grande lo decide una persona en la app. */
    descuentoMaximo: 30,
    /** Subir o bajar el precio regular. */
    cambioDePrecioMaximo: 50,
    tareasAplicadasPorDia: 10,
    /** El stock que se puede poner o sumar de una vez: más es casi seguro un error de dedo. */
    stockMaximo: 100000,
    /** Completar con IA tarda cerca de un minuto por producto y cuesta: una tarea admite pocos, y la tienda un tope por día. */
    productosContenido: 25,
    contenidoPorDia: 50,
} as const;

export interface ParametrosDeTarea {
    /** precio */
    cambio?: { tipo: 'porcentaje' | 'fijo'; valor: number };
    /** renombrar: agregar texto al principio o al final del nombre, o reemplazar un texto por otro */
    nombre?: { tipo: 'inicio' | 'final' | 'reemplazar'; texto?: string; buscar?: string; por?: string };
    /** contenido: la tanda de IA que se lanzó al aplicar (para seguir su avance) */
    loteId?: string;
    /** stock: poner una cantidad, o sumar o restar unidades */
    stock?: { tipo: 'fijo' | 'sumar' | 'restar'; valor: number };
    /** descuento */
    porcentaje?: number;
    precioConDescuento?: number;
    quitar?: boolean;
    desde?: string | null;
    hasta?: string | null;
}

/** De un producto, lo que hace falta para saber qué pasaría (viene de ProductsService.estadoParaCambiarInventario). */
export interface FichaDeProducto {
    id: string;
    sku: string;
    name: string;
    price: number | null;
    salePrice: number | null;
    stock: number;
    vinculos: { marketplace: string; estado: string; deLaTienda: boolean; precioPropio: number | null }[];
}

export type Destino = 'inmediato' | 'revision' | 'no';

export interface ItemDeVistaPrevia {
    productId: string;
    sku: string;
    name: string;
    /** Lo que hay hoy y lo que quedará, ya dicho para leerse. */
    antes: string;
    despues: string;
    /** Dónde llegaría: se guarda al momento, queda por aprobar en Revisión, o no se puede. */
    destino: Destino;
    motivo?: string;
    aviso?: string;
    /** Los números detrás del texto: sirven para comprobar, al aplicar, que nada cambió, y para deshacer. */
    antesPrecio?: number | null;
    antesDescuento?: number | null;
    nuevoPrecio?: number;
    antesStock?: number;
    nuevoStock?: number;
    antesNombre?: string;
    nuevoNombre?: string;
}

/** Los canales a los que Synkro sabe mandar un descuento. */
export const CANALES_CON_DESCUENTO = ['falabella', 'mercadolibre', 'woocommerce', 'ripley'];

const soles = (n: number | null) => (n === null ? 'sin precio' : `S/ ${n.toFixed(2)}`);
const redondo = (n: number) => Math.round(n * 100) / 100;

const publicados = (f: FichaDeProducto) => f.vinculos.filter((v) => v.deLaTienda && ['published', 'paused'].includes(v.estado));

/** Producto que se está publicando, con error o publicado desde otra tienda: no se toca. */
const enOtroEstado = (f: FichaDeProducto) => publicados(f).length === 0 && f.vinculos.some((v) => v.estado !== 'removed');

const NO_TOCAR = 'Se está publicando, tiene un error en un canal o está en otra tienda: revísalo en la app.';

const NOMBRE_MAXIMO = 255;

/** El nombre que quedaría, o por qué no se puede. Solo texto exacto: nada se inventa. */
export function nuevoNombre(actual: string, c: NonNullable<ParametrosDeTarea['nombre']>): string | { motivo: string } {
    const limpiar = (t: string) => t.replace(/\s+/g, ' ').trim();
    let nuevo: string;
    if (c.tipo === 'reemplazar') {
        const buscar = c.buscar ?? '';
        const escapado = buscar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (!buscar.trim() || !new RegExp(escapado, 'i').test(actual)) return { motivo: 'El nombre no contiene ese texto.' };
        nuevo = limpiar(actual.replace(new RegExp(escapado, 'gi'), () => c.por ?? ''));
    } else {
        const texto = limpiar(c.texto ?? '');
        if (!texto) return { motivo: 'Falta el texto que se agrega.' };
        // Si ya lo tiene al principio o al final, no se repite.
        if (c.tipo === 'inicio' ? actual.toLowerCase().startsWith(texto.toLowerCase()) : actual.toLowerCase().endsWith(texto.toLowerCase())) return { motivo: 'El nombre ya lo tiene.' };
        nuevo = limpiar(c.tipo === 'inicio' ? `${texto} ${actual}` : `${actual} ${texto}`);
    }
    if (!nuevo) return { motivo: 'El nombre quedaría vacío.' };
    if (nuevo.length > NOMBRE_MAXIMO) return { motivo: `El nombre pasaría de ${NOMBRE_MAXIMO} caracteres.` };
    if (nuevo === actual) return { motivo: 'Ya se llama así.' };
    return nuevo;
}

/** Qué pasaría con UN producto. No guarda nada. */
export function armarItem(accion: AccionDeIa, p: ParametrosDeTarea, f: FichaDeProducto, hoy?: string): ItemDeVistaPrevia {
    const base = { productId: f.id, sku: f.sku, name: f.name };
    const activos = publicados(f);
    const dondeLlega: Destino = activos.length ? 'revision' : 'inmediato';

    if (accion === 'apagar' || accion === 'prender') {
        const quiere = accion === 'apagar' ? 'published' : 'paused';
        const canales = [...new Set(f.vinculos.filter((v) => v.deLaTienda && v.estado === quiere).map((v) => v.marketplace))];
        if (!canales.length) {
            return { ...base, antes: accion === 'apagar' ? 'No está a la venta' : 'No está pausado', despues: '—', destino: 'no', motivo: accion === 'apagar' ? 'No está publicado en ningún canal de esta tienda.' : 'No está pausado en ningún canal.' };
        }
        return { ...base, antes: accion === 'apagar' ? `A la venta en ${canales.join(', ')}` : `Pausado en ${canales.join(', ')}`, despues: accion === 'apagar' ? 'Pausado' : 'A la venta', destino: 'inmediato' };
    }

    if (accion === 'renombrar' || accion === 'contenido') {
        // Como en el MCP: solo se tocan productos que nunca estuvieron en un canal de venta.
        if (f.vinculos.length) return { ...base, antes: f.name, despues: '—', destino: 'no', motivo: 'Está (o estuvo) en un canal de venta: eso se cambia en la app.' };
        if (accion === 'contenido') return { ...base, antes: 'Campos por completar', despues: 'La IA completa solo lo que esté vacío', destino: 'inmediato' };
        const nuevo = nuevoNombre(f.name, p.nombre!);
        if (typeof nuevo !== 'string') return { ...base, antes: f.name, despues: '—', destino: 'no', motivo: nuevo.motivo };
        return { ...base, antes: f.name, despues: nuevo, destino: 'inmediato', antesNombre: f.name, nuevoNombre: nuevo };
    }

    if (accion === 'stock') {
        const c = p.stock!;
        const antes = `${f.stock} ${f.stock === 1 ? 'unidad' : 'unidades'}`;
        if (enOtroEstado(f)) return { ...base, antes, despues: '—', destino: 'no', motivo: NO_TOCAR };
        const bruto = c.tipo === 'fijo' ? c.valor : c.tipo === 'sumar' ? f.stock + c.valor : f.stock - c.valor;
        const nuevo = Math.min(Math.max(0, Math.trunc(bruto)), LIMITES.stockMaximo);
        if (nuevo === f.stock) return { ...base, antes, despues: antes, destino: 'no', motivo: 'Ya tiene ese stock.' };
        const avisos: string[] = [];
        if (bruto < 0) avisos.push(`Tenía ${f.stock} y se restan ${c.valor}: quedaría en 0, no en negativo.`);
        if (bruto > LIMITES.stockMaximo) avisos.push(`El máximo por producto es ${LIMITES.stockMaximo}.`);
        return { ...base, antes, despues: `${nuevo} ${nuevo === 1 ? 'unidad' : 'unidades'}`, destino: dondeLlega, antesStock: f.stock, nuevoStock: nuevo, ...(avisos.length ? { aviso: avisos.join(' ') } : {}) };
    }

    if (enOtroEstado(f)) return { ...base, antes: soles(f.price), despues: '—', destino: 'no', motivo: NO_TOCAR };

    if (accion === 'precio') {
        const c = p.cambio!;
        if (f.price === null || !(f.price > 0)) return { ...base, antes: soles(f.price), despues: '—', destino: 'no', motivo: 'No tiene un precio con el que calcular.' };
        const nuevo = redondo(c.tipo === 'porcentaje' ? f.price * (1 + c.valor / 100) : c.valor);
        if (!(nuevo > 0)) return { ...base, antes: soles(f.price), despues: '—', destino: 'no', motivo: 'El precio nuevo tendría que ser mayor que 0.' };
        if (nuevo === redondo(f.price)) return { ...base, antes: soles(f.price), despues: soles(nuevo), destino: 'no', motivo: 'Ya tiene ese precio.' };
        const propios = activos.filter((v) => v.precioPropio !== null);
        return {
            ...base,
            antes: soles(f.price),
            despues: soles(nuevo),
            destino: dondeLlega,
            antesPrecio: f.price,
            nuevoPrecio: nuevo,
            ...(propios.length ? { aviso: `Tienen precio propio y no tomarán el nuevo: ${propios.map((v) => `${v.marketplace} (${v.precioPropio})`).join(', ')}.` } : {}),
        };
    }

    // descuento
    if (activos.length && !activos.some((v) => CANALES_CON_DESCUENTO.includes(v.marketplace))) {
        return { ...base, antes: soles(f.price), despues: '—', destino: 'no', motivo: 'Está publicado solo en canales a los que Synkro no puede mandar descuentos.' };
    }
    if (p.quitar) {
        if (!activos.length && f.salePrice === null) return { ...base, antes: 'Sin descuento', despues: 'Sin descuento', destino: 'no', motivo: 'No tiene descuento.' };
        return {
            ...base,
            antes: f.salePrice === null ? 'Con descuento' : soles(f.salePrice),
            despues: soles(f.price),
            destino: dondeLlega,
            antesPrecio: f.price,
            antesDescuento: f.salePrice,
            ...(activos.some((v) => v.marketplace === 'falabella') ? { aviso: 'Falabella no deja quitar un descuento desde Synkro: hay que quitarlo también en su Seller Center.' } : {}),
        };
    }
    try {
        const d = calcularDescuento(Number(f.price), p.porcentaje !== undefined
            ? { modo: 'porcentaje', valor: p.porcentaje, desde: p.desde, hasta: p.hasta }
            : { modo: 'precio', valor: p.precioConDescuento!, desde: p.desde, hasta: p.hasta }, hoy);
        if (d.porcentaje > LIMITES.descuentoMaximo) {
            return { ...base, antes: soles(f.price), despues: soles(d.salePrice), destino: 'no', motivo: `Sería un ${d.porcentaje} % de descuento: el máximo por tarea es ${LIMITES.descuentoMaximo} %.` };
        }
        const avisos: string[] = [];
        const propios = activos.filter((v) => v.precioPropio !== null);
        if (propios.length) avisos.push(`Tienen precio propio, revisa que el descuento tenga sentido allí: ${propios.map((v) => `${v.marketplace} (${v.precioPropio})`).join(', ')}.`);
        if (activos.some((v) => v.marketplace === 'mercadolibre') && (d.porcentaje < 5 || d.porcentaje > 80)) avisos.push('Mercado Libre solo admite descuentos entre 5 % y 80 %.');
        return { ...base, antes: soles(f.price), despues: `${soles(d.salePrice)} (${d.porcentaje} %, hasta ${d.hasta})`, destino: dondeLlega, antesPrecio: f.price, antesDescuento: f.salePrice, ...(avisos.length ? { aviso: avisos.join(' ') } : {}) };
    } catch (error: any) {
        return { ...base, antes: soles(f.price), despues: '—', destino: 'no', motivo: error.message };
    }
}

/** Lo que se puede decir de toda la tarea antes de aplicarla. */
export function resumenDeAlcance(accion: AccionDeIa, items: readonly ItemDeVistaPrevia[]): string {
    const n = (d: Destino) => items.filter((i) => i.destino === d).length;
    const s = (d: Destino, uno: string, varios: string) => `${n(d)} ${n(d) === 1 ? uno : varios}`;
    const partes: string[] = [];
    if (n('inmediato') && accion === 'renombrar') partes.push(s('inmediato', 'se renombra al momento', 'se renombran al momento'));
    else if (n('inmediato') && accion === 'contenido') partes.push(s('inmediato', 'se completa con IA (tarda cerca de un minuto cada uno)', 'se completan con IA (tardan cerca de un minuto cada uno)'));
    else if (n('inmediato')) partes.push(accion === 'apagar' ? s('inmediato', 'se pausa al momento', 'se pausan al momento') : accion === 'prender' ? s('inmediato', 'vuelve a la venta al momento', 'vuelven a la venta al momento') : s('inmediato', 'se guarda al momento (no está en ningún canal)', 'se guardan al momento (no están en ningún canal)'));
    if (n('revision')) partes.push(s('revision', 'queda pendiente en Marketplaces → Revisión hasta que una persona lo apruebe', 'quedan pendientes en Marketplaces → Revisión hasta que una persona los apruebe'));
    if (n('no')) partes.push(s('no', 'no se toca', 'no se tocan'));
    return `${items.length} ${items.length === 1 ? 'producto' : 'productos'}: ${partes.join('; ') || 'nada que cambiar'}.`;
}
