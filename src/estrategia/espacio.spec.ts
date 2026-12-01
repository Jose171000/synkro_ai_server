import { armarHilos, enlaceValido, textoLimpio, tocaAvisar } from './espacio';

const fila = (id: string, extra: Partial<Parameters<typeof armarHilos>[0][number]> = {}) => ({
    id, parentId: null, title: null, body: id, authorId: 'u1', authorName: 'Ana', authorSide: 'synkro' as const, createdAt: new Date('2026-12-01T10:00:00Z'), ...extra,
});

describe('enlaces de documentos', () => {
    it('acepta http y https, y completa el https si falta', () => {
        expect(enlaceValido('https://drive.google.com/file/d/1')).toBe('https://drive.google.com/file/d/1');
        expect(enlaceValido('  docs.google.com/document/d/2 ')).toBe('https://docs.google.com/document/d/2');
        expect(enlaceValido('http://sitio.pe/a')).toBe('http://sitio.pe/a');
    });

    it('rechaza lo que no sea una página web segura de abrir', () => {
        for (const malo of ['javascript:alert(1)', 'data:text/html,hola', 'file:///c:/x', 'ftp://x.pe/a', 'https://user:clave@x.pe', 'hola', '', '   ', `https://x.pe/${'a'.repeat(500)}`]) {
            expect(enlaceValido(malo)).toBeNull();
        }
        expect(enlaceValido(undefined)).toBeNull();
    });
});

describe('texto', () => {
    it('recorta, limita y devuelve null si queda vacío', () => {
        expect(textoLimpio('  hola  ', 10)).toBe('hola');
        expect(textoLimpio('abcdef', 3)).toBe('abc');
        expect(textoLimpio('   ', 10)).toBeNull();
        expect(textoLimpio(undefined, 10)).toBeNull();
    });
});

describe('hilos del tablón', () => {
    const filas = [
        fila('a', { title: 'Arranque', createdAt: new Date('2026-12-01T08:00:00Z') }),
        fila('b', { title: 'Lote 2', createdAt: new Date('2026-12-02T08:00:00Z'), authorId: 'u2', authorSide: 'cliente' }),
        fila('r2', { parentId: 'a', createdAt: new Date('2026-12-01T12:00:00Z') }),
        fila('r1', { parentId: 'a', createdAt: new Date('2026-12-01T09:00:00Z'), authorId: 'u2' }),
    ];

    it('los mensajes más nuevos van primero y las respuestas en orden de llegada', () => {
        const hilos = armarHilos(filas, 'u1', false);
        expect(hilos.map((h) => h.id)).toEqual(['b', 'a']);
        expect(hilos[1].respuestas.map((r) => r.id)).toEqual(['r1', 'r2']);
    });

    it('borra el autor o la agencia, no otro cliente', () => {
        const comoU1 = armarHilos(filas, 'u1', false);
        expect(comoU1.find((h) => h.id === 'a')!.puedeBorrar).toBe(true);
        expect(comoU1.find((h) => h.id === 'b')!.puedeBorrar).toBe(false);
        expect(comoU1.find((h) => h.id === 'a')!.respuestas.map((r) => r.puedeBorrar)).toEqual([false, true]);
        expect(armarHilos(filas, 'otro', true).every((h) => h.puedeBorrar)).toBe(true);
    });
});

describe('avisos de mensajes nuevos', () => {
    it('no repite el aviso a la misma persona antes de unos minutos, pero sí a otra o después', () => {
        const mapa = new Map<string, number>();
        const t0 = Date.parse('2026-12-01T10:00:00Z');
        expect(tocaAvisar(mapa, 'p1:ana@x.pe', t0)).toBe(true);
        expect(tocaAvisar(mapa, 'p1:ana@x.pe', t0 + 5 * 60 * 1000)).toBe(false);
        expect(tocaAvisar(mapa, 'p1:luis@x.pe', t0 + 5 * 60 * 1000)).toBe(true);
        expect(tocaAvisar(mapa, 'p2:ana@x.pe', t0 + 5 * 60 * 1000)).toBe(true);
        expect(tocaAvisar(mapa, 'p1:ana@x.pe', t0 + 11 * 60 * 1000)).toBe(true);
    });
});
