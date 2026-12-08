import { createHash } from 'crypto';
import type { AtributoIntercorp, CategoriaIntercorp } from './intercorp-api.service';

/**
 * Armar el producto que se envía a Intercorp (POST seller-product-service/v2/products), con la misma forma que usa su portal.
 * Intercorp no admite variantes: un producto de Synkro = un producto con un solo SKU, identificado por su UPC.
 * Todo es lógica pura (sin red), para poder probarla. Ver docs/intercorp-integracion.md.
 */

export interface DatosParaIntercorp {
    cuenta: string;
    nombre: string;
    /** HTML: Intercorp lo acepta y lo muestra tal cual. */
    descripcionHtml: string;
    upc: string;
    precio: number;
    /** Precio con descuento, si hay uno vigente. */
    precioOferta?: number | null;
    ofertaDesde?: string | null;
    ofertaHasta?: string | null;
    stock: number;
    /** Medidas del paquete: cm y kg (Synkro); Intercorp pide gramos. */
    alto?: number | null;
    ancho?: number | null;
    largo?: number | null;
    pesoKg?: number | null;
    /** Direcciones de las fotos YA subidas a Intercorp. */
    imagenes: string[];
    categoria: CategoriaIntercorp;
    marca: { id: string; name: string };
    tiendas: { id: string; name: string; code: string; accountName: string }[];
    atributos: AtributoIntercorp[];
    /** Valor elegido de cada atributo, por nombre o por id. */
    valores: Record<string, string>;
}

const normal = (t: string) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const numero = (v: unknown): number | null => {
    const n = Number(String(v ?? '').replace(',', '.').replace(/[^0-9.\-]/g, ''));
    return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
};

/**
 * El valor de la lista de Intercorp que corresponde a lo escrito: igual sin tildes ni mayúsculas; si no, igual sin signos; si no, el
 * único valor que lo contiene o que está contenido en lo escrito («Si» → «Sí»; «Negro mate» → «Negro» solo si no hay otro parecido).
 */
export function opcionDeLista(valores: { fieldValueId: number | null; value: string }[], escrito: string) {
    const n = normal(escrito);
    if (!n) return null;
    const exacta = valores.find((v) => normal(v.value) === n);
    if (exacta) return exacta;
    const sinSignos = (t: string) => normal(t).replace(/[^a-z0-9ñ ]/g, '').replace(/s+/g, ' ').trim();
    const s = sinSignos(escrito);
    const igual = valores.filter((v) => sinSignos(v.value) === s);
    if (igual.length === 1) return igual[0];
    const parecidas = valores.filter((v) => {
        const o = sinSignos(v.value);
        // Palabras completas: «casino» no contiene «Sí» ni «No».
        return o.length >= 2 && s.length >= 2 && (` ${o} `.includes(` ${s} `) || ` ${s} `.includes(` ${o} `));
    });
    return parecidas.length === 1 ? parecidas[0] : null;
}

/** El valor elegido para un atributo: por su id, por su nombre exacto o por su nombre sin tildes. */
function valorDe(atributo: AtributoIntercorp, valores: Record<string, string>): string {
    if (valores[atributo.id] != null) return String(valores[atributo.id]).trim();
    if (valores[atributo.name] != null) return String(valores[atributo.name]).trim();
    const clave = Object.keys(valores).find((k) => normal(k) === normal(atributo.name));
    return clave ? String(valores[clave]).trim() : '';
}

/** Medidas que Intercorp pide como atributo (Alto, Ancho, Largo) se completan con las del paquete si faltan. */
function valorPorDefecto(atributo: AtributoIntercorp, d: DatosParaIntercorp): string {
    const n = normal(atributo.name);
    const medida = n === 'alto' ? d.alto : n === 'ancho' ? d.ancho : n === 'largo' ? d.largo : null;
    return medida != null && medida > 0 ? String(medida) : '';
}

export interface ResultadoDeArmado {
    cuerpo: Record<string, any> | null;
    /** Lo que impide enviarlo, en palabras. */
    errores: string[];
    /** Lo que se envía sin problema pero conviene saber (atributos opcionales sin valor que no se entendieron, etc.). */
    avisos: string[];
}

export function armarProductoIntercorp(d: DatosParaIntercorp): ResultadoDeArmado {
    const errores: string[] = [];
    const avisos: string[] = [];
    const nombre = String(d.nombre ?? '').trim();
    const upc = String(d.upc ?? '').trim();
    if (!nombre) errores.push('Falta el nombre del producto.');
    if (nombre.length > 150) errores.push(`El nombre tiene ${nombre.length} caracteres; Intercorp admite hasta 150.`);
    if (!String(d.descripcionHtml ?? '').trim()) errores.push('Falta la descripción.');
    if (!upc) errores.push('Falta el UPC (código de barras) del producto.');
    else if (!/^[0-9A-Za-z-]{6,20}$/.test(upc)) errores.push(`El UPC «${upc}» no es válido: solo letras, números y guiones (6 a 20).`);
    if (!(d.precio > 0)) errores.push('Falta el precio.');
    if (d.precioOferta != null && !(d.precioOferta > 0 && d.precioOferta < d.precio)) errores.push('El precio de oferta tiene que ser menor que el precio normal.');
    if (!d.imagenes.length) errores.push('Falta al menos una foto.');
    if (!d.categoria?.id) errores.push('Falta la categoría de Intercorp.');
    if (!d.marca?.id) errores.push('Falta la marca (tiene que existir en Intercorp).');
    if (!d.tiendas.length) errores.push('La categoría no se puede vender en ninguna tienda de Intercorp.');
    for (const [campo, v] of [['alto', d.alto], ['ancho', d.ancho], ['largo', d.largo], ['peso', d.pesoKg]] as const) {
        if (!(Number(v) > 0)) errores.push(`Falta el ${campo} del paquete.`);
    }

    const especificaciones: any[] = [];
    for (const a of d.atributos.filter((x) => !x.isStockKeepingUnit)) {
        const elegido = valorDe(a, d.valores) || valorPorDefecto(a, d);
        if (!elegido) {
            if (a.isRequired) errores.push(`Falta el atributo obligatorio «${a.name}».`);
            continue;
        }
        let valor: { fieldValueId: number | null; value: string; isActive: boolean };
        if (a.tipo === 'Combo' || a.tipo === 'Radio') {
            const opcion = opcionDeLista(a.valores, elegido);
            if (!opcion) {
                const msg = `«${elegido}» no es un valor de «${a.name}» en Intercorp.`;
                if (a.isRequired) errores.push(msg); else avisos.push(`${msg} No se envía.`);
                continue;
            }
            valor = { fieldValueId: opcion.fieldValueId, value: opcion.value, isActive: true };
        } else if (a.tipo === 'Número') {
            const n = numero(elegido);
            if (n === null) {
                const msg = `«${a.name}» tiene que ser un número (llegó «${elegido}»).`;
                if (a.isRequired) errores.push(msg); else avisos.push(`${msg} No se envía.`);
                continue;
            }
            valor = { fieldValueId: null, value: String(n), isActive: true };
        } else {
            valor = { fieldValueId: null, value: elegido.slice(0, 500), isActive: true };
        }
        const c = a.crudo ?? {};
        especificaciones.push({
            id: a.id,
            name: a.name,
            categoryIds: c.categoryIds ?? [],
            description: c.description ?? '',
            defaultValue: c.defaultValue ?? '',
            isActive: true,
            isStockKeepingUnit: false,
            isRequired: a.isRequired,
            specificationFieldType: c.specificationFieldType ?? { fieldTypeName: a.tipo },
            specificationFieldValues: [valor],
        });
    }

    if (errores.length) return { cuerpo: null, errores, avisos };

    const gramos = Math.round(Number(d.pesoKg) * 1000);
    const cuerpo = {
        accountName: d.cuenta,
        id: null,
        name: nombre,
        description: d.descripcionHtml,
        brand: { id: d.marca.id, name: d.marca.name, isActive: true },
        category: { id: d.categoria.id, name: d.categoria.name, namePath: d.categoria.namePath.endsWith('/') ? d.categoria.namePath : `${d.categoria.namePath}/` },
        marketplaces: d.tiendas.map((t) => ({ id: t.id, name: t.name, code: t.code, accountName: t.accountName })),
        productSpecifications: especificaciones,
        skus: [{
            id: null,
            productId: null,
            skuName: nombre,
            upc,
            price: {
                listPrice: Math.round(d.precio * 100) / 100,
                price: d.precioOferta != null ? Math.round(d.precioOferta * 100) / 100 : null,
                priceValidFrom: d.precioOferta != null ? d.ofertaDesde ?? null : null,
                priceValidUntil: d.precioOferta != null ? d.ofertaHasta ?? null : null,
            },
            dimension: {
                height: Number(d.alto),
                length: Number(d.largo),
                weight: gramos,
                width: Number(d.ancho),
                cubicWeight: String(Math.round(Number(d.alto) * Number(d.largo) * Number(d.ancho))),
            },
            images: d.imagenes.slice(0, 10).map((imageUrl) => ({ imageUrl })),
            inventory: { totalQuantity: Math.max(0, Math.trunc(Number(d.stock) || 0)) },
            skuSpecifications: [],
        }],
    };
    return { cuerpo, errores, avisos };
}

/**
 * Un UPC para un producto que no tiene: EAN-13 de uso interno (empieza con 2, el rango que GS1 reserva para códigos propios de la
 * tienda; parecido a los que ya usan los vendedores en Intercorp, como 2026101400012) con su dígito de control válido.
 * `base` son 12 dígitos; se toma de la fecha y un correlativo.
 */
export function upcInterno(fecha: Date, correlativo: number): string {
    const yyyy = fecha.getUTCFullYear();
    const mm = String(fecha.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(fecha.getUTCDate()).padStart(2, '0');
    const base = `${yyyy}${mm}${dd}${String(Math.max(0, correlativo) % 10000).padStart(4, '0')}`.slice(0, 12);
    return base + digitoDeControlEan(base);
}

export function digitoDeControlEan(doce: string): string {
    const suma = doce.split('').reduce((s, c, i) => s + Number(c) * (i % 2 === 0 ? 1 : 3), 0);
    return String((10 - (suma % 10)) % 10);
}

/** Hasta cuántos valores de una lista cerrada se guardan para la IA (algunas, como «Tipo de producto», tienen miles). */
export const MAX_OPCIONES_INTERCORP = 400;

/** Los atributos de una categoría de Intercorp en el formato con el que Synkro se los da a la IA. */
export function atributosParaLaIa(lista: AtributoIntercorp[]) {
    return lista.filter((a) => !a.isStockKeepingUnit).map((a) => {
        const cerrada = (a.tipo === 'Combo' || a.tipo === 'Radio') && a.valores.length > 0;
        const opciones = cerrada ? a.valores.map((v) => v.value).filter(Boolean) : [];
        return {
            name: a.name,
            // Con su código, la IA recibe la lista completa si es corta o los valores más parecidos al producto si es larga (como Ripley).
            ...(cerrada ? { listCode: `intercorp:${a.id}` } : {}),
            description: cerrada
                ? `${a.name} (elige un valor de la lista${opciones.length > MAX_OPCIONES_INTERCORP ? '; la lista es más larga, usa el valor exacto más cercano' : ''})`
                : a.tipo === 'Número' ? `${a.name} (solo el número, sin unidad)` : a.name,
            example: opciones[0] ?? '',
            isRequired: a.isRequired,
            ...(cerrada ? { options: opciones.slice(0, MAX_OPCIONES_INTERCORP) } : {}),
            ...(a.tipo === 'Número' ? { valueType: 'number' } : {}),
        };
    });
}

export type TiendaIntercorp = { id: string; name: string; code: string; accountName: string };

/** Lo que se guarda de una categoría de Intercorp (marketplace_categories.channelData). */
export interface CategoriaGuardadaIntercorp {
    atributos: AtributoIntercorp[];
    tiendas: TiendaIntercorp[];
    /** Huella de lo que pide Intercorp: si no cambia, no hay nada que actualizar. */
    firma: string;
    revisadaEn: string;
}

/** Sin la copia de la lista de valores dentro de `crudo` (ya está en `valores`): ocupa la mitad. */
export function paraGuardarIntercorp(lista: AtributoIntercorp[]): AtributoIntercorp[] {
    return lista.map((a) => {
        const { specificationFieldValues: _repetida, ...crudo } = (a.crudo ?? {}) as Record<string, any>;
        return { ...a, crudo };
    });
}

/** Huella de los atributos (nombre, obligatorio, tipo y valores con su id) y de las tiendas; no depende del orden. */
export function firmaDeCategoriaIntercorp(lista: AtributoIntercorp[], tiendas: TiendaIntercorp[]): string {
    const atributos = [...lista]
        .map((a) => [a.id, a.name, a.isRequired, a.isStockKeepingUnit, a.tipo, [...a.valores].map((v) => `${v.fieldValueId}=${v.value}`).sort()])
        .sort((x, y) => String(x[0]).localeCompare(String(y[0])));
    const lugares = tiendas.map((t) => `${t.id}|${t.accountName}`).sort();
    return createHash('sha256').update(JSON.stringify({ atributos, lugares })).digest('hex');
}

/** El SKU al que se manda el stock y el total que se le pone (disponible de Synkro + lo reservado en Intercorp). */
export function calcularStockIntercorp(producto: any, stockDeSynkro: number): { skuId: string; totalQuantity: number; reservado: number } {
    const skus: any[] = Array.isArray(producto?.skus) ? producto.skus.filter((s: any) => s?.id) : [];
    if (skus.length !== 1) throw new Error(`El producto de Intercorp tiene ${skus.length} SKU; Synkro espera uno solo. No se envió nada.`);
    const reservado = Math.max(0, Math.trunc(Number(skus[0]?.inventory?.reservedQuantity) || 0));
    const disponible = Math.max(0, Math.trunc(Number(stockDeSynkro) || 0));
    return { skuId: String(skus[0].id), totalQuantity: disponible + reservado, reservado };
}

/** Todos los SKU salen, salvo que INTERCORP_PUSH_SKUS limite a algunos (separados por coma; vacío o «*» = todos). */
export function skuPermitidoParaIntercorp(sku: string, lista: string | undefined = process.env.INTERCORP_PUSH_SKUS): boolean {
    const texto = (lista ?? '').trim();
    if (!texto) return true;
    if (texto === '*') return true;
    return texto.split(',').map((x) => x.trim()).filter(Boolean).includes(sku);
}
