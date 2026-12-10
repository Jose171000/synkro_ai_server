/**
 * Código de barras del producto (UPC/EAN/GTIN), guardado en `aiAttributes.ean` y de dónde salió en `aiAttributes.ean_origen`.
 * Se busca para todos los productos (como el SKU) y solo se muestra cuando el producto va a Intercorp, que lo exige.
 * Funciones puras, sin red.
 */

export type OrigenUpc = 'usuario' | 'foto' | 'texto' | 'importado' | 'generado' | 'guardado';

/** Dígito de control GS1 de un código sin su último dígito (sirve para EAN-8, UPC-A, EAN-13 y GTIN-14). */
export function digitoGs1(cuerpo: string): string {
    let suma = 0;
    for (let i = 0; i < cuerpo.length; i++) {
        // De derecha a izquierda: el primero pesa 3, el siguiente 1, y así.
        const peso = (cuerpo.length - 1 - i) % 2 === 0 ? 3 : 1;
        suma += Number(cuerpo[i]) * peso;
    }
    return String((10 - (suma % 10)) % 10);
}

/** Un código de barras real: 8, 12, 13 o 14 dígitos con su dígito de control correcto (y no todo ceros). */
export function esCodigoGs1(codigo: unknown): boolean {
    const c = String(codigo ?? '').trim();
    if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(c) || /^0+$/.test(c)) return false;
    return digitoGs1(c.slice(0, -1)) === c[c.length - 1];
}

/**
 * Códigos de uso interno: GS1 reserva los EAN-13 que empiezan con 2 (y los UPC-A con 2) para uso dentro de una tienda. Ningún
 * fabricante del mundo recibe uno de esos, así que un código interno nunca es el de un producto real de otra marca.
 */
export function esCodigoInterno(codigo: unknown): boolean {
    const c = String(codigo ?? '').trim();
    return (c.length === 13 || c.length === 12) && c.startsWith('2');
}

/**
 * Lo que la persona escribe: solo números (también se aceptan guiones o espacios, que se quitan), de 8 a 14. No se exige el dígito de
 * control: hay vendedores en Intercorp que usan códigos propios sin él (2026101400012). Devuelve el código limpio o el problema.
 */
export function limpiarUpcEscrito(texto: unknown): { codigo: string } | { error: string } {
    const c = String(texto ?? '').replace(/[\s-]/g, '');
    if (!c) return { error: 'Escribe el código de barras.' };
    if (!/^\d+$/.test(c)) return { error: 'El código de barras solo lleva números.' };
    if (c.length < 8 || c.length > 14) return { error: `El código de barras tiene entre 8 y 14 números (este tiene ${c.length}).` };
    return { codigo: c };
}

/** Palabras que suelen ir antes de un código de barras en un texto. */
const ANTES_DEL_CODIGO = /(ean|upc|gtin|c[oó]digo\s+de\s+barras|barcode|c[oó]d\.?\s*barras)\s*[:#nº°.\-]*\s*$/i;

/**
 * Un código de barras escrito en textos del producto (título, descripción, atributos). Solo números con dígito de control válido, para
 * no confundirlo con un modelo, un teléfono o un precio. Si hay varios, gana el que va precedido de «EAN», «UPC», «código de barras»…;
 * si sigue habiendo más de uno distinto, no se adivina.
 */
export function buscarUpcEnTexto(textos: Array<string | null | undefined>): string | null {
    const conPalabra = new Set<string>();
    const sueltos = new Set<string>();
    for (const texto of textos) {
        const t = String(texto ?? '').replace(/<[^>]+>/g, ' ');
        for (const m of t.matchAll(/(?<!\d|\d[.,])\d[\d \-]{6,18}\d(?!\d|[.,]\d)/g)) {
            const codigo = m[0].replace(/[ \-]/g, '');
            if (!esCodigoGs1(codigo)) continue;
            const antes = t.slice(Math.max(0, (m.index ?? 0) - 30), m.index ?? 0);
            (ANTES_DEL_CODIGO.test(antes) ? conPalabra : sueltos).add(codigo);
        }
    }
    if (conPalabra.size === 1) return [...conPalabra][0];
    if (conPalabra.size === 0 && sueltos.size === 1) return [...sueltos][0];
    return null;
}

/**
 * El código de barras de un producto y de dónde sale: el guardado; si no, el que la IA leyó en las fotos; si no, uno escrito en sus
 * textos. Null si no hay ninguno (al publicar en Intercorp se crea uno).
 */
export function upcDelProducto(attrs: Record<string, any> | null | undefined, textos: Array<string | null | undefined>): { codigo: string; origen: OrigenUpc } | null {
    const a = attrs ?? {};
    const guardado = String(a.ean ?? '').trim() || String(a.gtin ?? '').trim();
    if (guardado) return { codigo: guardado, origen: (a.ean_origen as OrigenUpc) || 'guardado' };
    const deFoto = String(a.vision?.barcode ?? '').trim();
    if (esCodigoGs1(deFoto)) return { codigo: deFoto, origen: 'foto' };
    const deTexto = buscarUpcEnTexto([...textos, ...Object.values(a).filter((v) => typeof v === 'string')]);
    return deTexto ? { codigo: deTexto, origen: 'texto' } : null;
}

/**
 * Un código creado por Synkro: EAN-13 de uso interno que empieza con 29 (rango que GS1 reserva para uso interno: no choca con ningún
 * producto real) seguido de un número de una secuencia única para todo Synkro (no se repite entre tiendas) y su dígito de control.
 */
export function upcGenerado(numero: number): string {
    const cuerpo = `29${String(Math.trunc(numero) % 1e10).padStart(10, '0')}`;
    return cuerpo + digitoGs1(cuerpo);
}
