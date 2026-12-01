/**
 * Para no crear dos veces lo mismo: la IA puede sacar de una reunión un pendiente que ya existe (lo escribieron a mano o salió de la
 * reunión anterior) o repetirse a sí misma. Se comparan los títulos por sus palabras, sin tildes ni mayúsculas.
 */
const SIN_VALOR = new Set(['de', 'la', 'el', 'en', 'para', 'con', 'los', 'las', 'del', 'que', 'por', 'una', 'uno', 'sus', 'mas', 'hay', 'nos', 'les', 'todo', 'toda']);

/** Las palabras que cuentan de un título, reducidas a su raíz de cinco letras («lanzar» y «lanzamiento» coinciden). */
export function raices(titulo: string): Set<string> {
    const limpio = titulo.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    return new Set(limpio.split(/[^a-z0-9]+/).filter((p) => p.length >= 3 && !SIN_VALOR.has(p)).map((p) => p.slice(0, 5)));
}

/** ¿Es lo mismo que alguno de los existentes? Comparten al menos dos raíces y casi todo lo del más corto. */
export function esRepetido(titulo: string, existentes: readonly string[]): boolean {
    const a = raices(titulo);
    if (a.size < 2) return false;
    return existentes.some((otro) => {
        const b = raices(otro);
        if (b.size < 2) return false;
        const comunes = [...a].filter((r) => b.has(r)).length;
        return comunes >= 2 && comunes / Math.min(a.size, b.size) >= 0.75;
    });
}

/** De una lista nueva, lo que no repite a los existentes ni a lo ya elegido en la misma lista. Devuelve también cuántos quitó. */
export function sinRepetidos<T extends { titulo: string }>(nuevos: readonly T[], existentes: readonly string[]): { quedan: T[]; quitados: number } {
    const vistos = [...existentes];
    const quedan: T[] = [];
    for (const p of nuevos) {
        if (esRepetido(p.titulo, vistos)) continue;
        quedan.push(p);
        vistos.push(p.titulo);
    }
    return { quedan, quitados: nuevos.length - quedan.length };
}
