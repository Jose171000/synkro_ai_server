/** Reglas del espacio del proyecto (mensajes y documentos), sin acceso a la base. */

export const MAXIMO_DE_MENSAJES = 200;
export const MAXIMO_DE_DOCUMENTOS = 100;

/** Un enlace que se pueda abrir con seguridad: solo http o https, sin usuario ni contraseña dentro. */
export function enlaceValido(texto: string | undefined | null): string | null {
    const bruto = (texto ?? '').trim();
    if (!bruto || bruto.length > 500) return null;
    try {
        const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(bruto) ? bruto : `https://${bruto}`);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
        if (url.username || url.password || !url.hostname.includes('.')) return null;
        return url.toString();
    } catch {
        return null;
    }
}

/** Texto sin espacios de sobra, o null si queda vacío. */
export const textoLimpio = (t: string | undefined | null, maximo: number): string | null => (t ?? '').replace(/\r\n/g, '\n').trim().slice(0, maximo) || null;

/** Cada cuánto se avisa a una misma persona de mensajes nuevos en un mismo proyecto: una conversación no llena su bandeja. */
export const MINUTOS_ENTRE_AVISOS = 10;

/** ¿Toca avisar? Guarda la hora del último aviso en el mapa que se le pasa. */
export function tocaAvisar(ultimos: Map<string, number>, clave: string, ahora = Date.now()): boolean {
    const espera = MINUTOS_ENTRE_AVISOS * 60 * 1000;
    const antes = ultimos.get(clave);
    if (antes !== undefined && ahora - antes < espera) return false;
    ultimos.set(clave, ahora);
    // El mapa no crece sin fin: se olvidan los avisos viejos.
    if (ultimos.size > 2000) for (const [k, v] of ultimos) if (ahora - v >= espera) ultimos.delete(k);
    return true;
}

export interface MensajeCrudo {
    id: string;
    parentId: string | null;
    title: string | null;
    body: string;
    authorId: string | null;
    authorName: string | null;
    authorSide: 'synkro' | 'cliente';
    createdAt: Date;
}

/** Los mensajes más nuevos primero, cada uno con sus respuestas en orden de llegada. */
export function armarHilos(filas: readonly MensajeCrudo[], usuarioId: string, agencia: boolean) {
    const respuestas = new Map<string, MensajeCrudo[]>();
    for (const f of filas) if (f.parentId) respuestas.set(f.parentId, [...(respuestas.get(f.parentId) ?? []), f]);
    const vista = (f: MensajeCrudo) => ({
        id: f.id,
        title: f.title,
        body: f.body,
        authorName: f.authorName,
        authorSide: f.authorSide,
        createdAt: f.createdAt,
        // Quien lo escribió o la agencia puede borrarlo.
        puedeBorrar: agencia || f.authorId === usuarioId,
    });
    return filas
        .filter((f) => !f.parentId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((f) => ({ ...vista(f), respuestas: (respuestas.get(f.id) ?? []).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map(vista) }));
}
