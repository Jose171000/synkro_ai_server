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

export const MAXIMO_DE_ARCHIVO = 5 * 1024 * 1024;
export const MAXIMO_DE_ARCHIVOS = 25;

export class ArchivoNoValido extends Error { }

const PDF = [0x25, 0x50, 0x44, 0x46];
const ZIP = [0x50, 0x4b, 0x03, 0x04];
const OLE = [0xd0, 0xcf, 0x11, 0xe0];
const PNG = [0x89, 0x50, 0x4e, 0x47];
const JPG = [0xff, 0xd8, 0xff];

/** Lo que se acepta, por extensión: el tipo con que se devuelve y cómo debe empezar el archivo (texto = sin bytes nulos). */
const TIPOS_DE_ARCHIVO: Record<string, { mime: string; empieza: number[] | 'texto' }> = {
    pdf: { mime: 'application/pdf', empieza: PDF },
    docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', empieza: ZIP },
    xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', empieza: ZIP },
    pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', empieza: ZIP },
    doc: { mime: 'application/msword', empieza: OLE },
    xls: { mime: 'application/vnd.ms-excel', empieza: OLE },
    ppt: { mime: 'application/vnd.ms-powerpoint', empieza: OLE },
    png: { mime: 'image/png', empieza: PNG },
    jpg: { mime: 'image/jpeg', empieza: JPG },
    jpeg: { mime: 'image/jpeg', empieza: JPG },
    csv: { mime: 'text/csv', empieza: 'texto' },
    txt: { mime: 'text/plain', empieza: 'texto' },
};

export const EXTENSIONES_DE_ARCHIVO = Object.keys(TIPOS_DE_ARCHIVO);

/** El nombre sin carpetas ni caracteres raros, con su extensión, y como mucho 150 caracteres. */
export function nombreDeArchivo(original: string): string {
    // El navegador manda el nombre en bytes de latin1: se vuelve a leer como utf-8 para no romper las tildes.
    const leido = /[\u00c2\u00c3]/.test(original) ? Buffer.from(original, 'latin1').toString('utf8') : original;
    const base = leido.split(/[\\/]/).pop() ?? '';
    // eslint-disable-next-line no-control-regex
    const limpio = base.replace(/[\u0000-\u001f\u007f"<>:*?|]/g, '').replace(/\s+/g, ' ').trim();
    if (limpio.length <= 150) return limpio;
    const punto = limpio.lastIndexOf('.');
    return punto > 0 ? limpio.slice(0, 150 - (limpio.length - punto)) + limpio.slice(punto) : limpio.slice(0, 150);
}

/** ¿Es de verdad lo que dice su extensión? Por el nombre, el tamaño y cómo empieza. Devuelve el nombre limpio y el tipo con que se guarda. */
export function validarArchivo(contenido: Buffer, original: string): { nombre: string; mime: string } {
    const nombre = nombreDeArchivo(original ?? '');
    const extension = nombre.includes('.') ? nombre.split('.').pop()!.toLowerCase() : '';
    const tipo = TIPOS_DE_ARCHIVO[extension];
    if (!nombre || !tipo) throw new ArchivoNoValido('Ese tipo de archivo no se admite. Sube un PDF, Word, Excel, PowerPoint, imagen, CSV o texto.');
    if (!contenido?.length) throw new ArchivoNoValido('El archivo está vacío.');
    if (contenido.length > MAXIMO_DE_ARCHIVO) throw new ArchivoNoValido('El archivo pesa más de 5 MB. Súbelo a Drive y pega el enlace.');
    const bien = tipo.empieza === 'texto' ? !contenido.subarray(0, 4096).includes(0) : tipo.empieza.every((b, i) => contenido[i] === b);
    if (!bien) throw new ArchivoNoValido('El archivo no parece ser un ' + extension.toUpperCase() + ' válido.');
    return { nombre, mime: tipo.mime };
}

export const MAXIMO_DE_PUNTOS_DE_COLINA = 6;

/** Los puntos de la colina tal como llegan: etiqueta recortada, posición entera de 0 a 100, sin vacíos ni repetidos, y un tope. */
export function limpiarColina(puntos: readonly { label?: unknown; position?: unknown }[] | undefined): { label: string; position: number }[] {
    const vistos = new Set<string>();
    const limpios: { label: string; position: number }[] = [];
    for (const p of puntos ?? []) {
        const label = typeof p?.label === 'string' ? p.label.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
        const numero = typeof p?.position === 'number' ? p.position : Number(p?.position);
        if (!label || !Number.isFinite(numero)) continue;
        const clave = label.toLowerCase();
        if (vistos.has(clave)) continue;
        vistos.add(clave);
        limpios.push({ label, position: Math.min(100, Math.max(0, Math.round(numero))) });
    }
    return limpios.slice(0, MAXIMO_DE_PUNTOS_DE_COLINA);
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
