/**
 * Quién es quién en una reunión. Meet entrega nombres de cuentas de Google («jose Reátegui Torres»), que no siempre coinciden con
 * el perfil de Synkro («José Reátegui»): se comparan por palabras, sin tildes ni mayúsculas.
 */
export interface Persona {
    id: string;
    nombre: string;
}

export type Lado = 'synkro' | 'cliente';

const palabras = (nombre: string) => nombre.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter(Boolean);

/** ¿Son el mismo nombre? Todas las palabras del más corto están en el otro («Luis» y «Luis Quispe», o con un apellido de más). */
export function mismoNombre(a: string, b: string): boolean {
    const [x, y] = [palabras(a), palabras(b)];
    if (!x.length || !y.length) return false;
    const [corto, largo] = x.length <= y.length ? [x, y] : [y, x];
    return corto.every((p) => largo.includes(p));
}

/** La única persona de la lista que señala ese nombre; si señala a varias, ninguna. */
export function personaNombrada(nombre: string, personas: readonly Persona[]): Persona | null {
    const halladas = personas.filter((p) => mismoNombre(nombre, p.nombre));
    return new Set(halladas.map((p) => p.id)).size === 1 ? halladas[0] : null;
}

/** Los nombres que hablan en una transcripción «[hora] Nombre: texto». */
export function quienesHablan(transcripcion: string): string[] {
    return [...new Set([...transcripcion.matchAll(/^\[[^\]]*\] ([^:\n]+):/gm)].map((m) => m[1].trim()))];
}

/**
 * De qué lado está cada voz. La cuenta de la agencia («Synkro Ai») y quien coincida con el equipo son de Synkro (aunque su nombre
 * también esté en el cliente); quien coincida con el cliente, del cliente; al resto no se le supone lado.
 */
export function ladoDe(nombre: string, equipo: readonly Persona[], cliente: readonly Persona[]): Lado | null {
    if (palabras(nombre).includes('synkro')) return 'synkro';
    if (equipo.some((p) => mismoNombre(nombre, p.nombre))) return 'synkro';
    if (cliente.some((p) => mismoNombre(nombre, p.nombre))) return 'cliente';
    return null;
}

/** Lo que se le cuenta a la IA antes de resumir, para que sepa a quién le toca cada cosa. */
export function quienEsQuien(transcripcion: string, equipo: readonly Persona[], cliente: readonly Persona[]): string {
    const voces = quienesHablan(transcripcion).map((n) => {
        const lado = ladoDe(n, equipo, cliente);
        return `- ${n}: ${lado === 'synkro' ? 'equipo Synkro (la agencia)' : lado === 'cliente' ? 'cliente' : 'sin identificar'}`;
    });
    const lista = (p: readonly Persona[]) => [...new Set(p.map((x) => x.nombre))].join(', ') || 'ninguno registrado';
    return `Quién habla en esta reunión:\n${voces.join('\n')}\nEquipo Synkro de esta tienda: ${lista(equipo)}.\nPersonas del cliente: ${lista(cliente)}.`;
}
