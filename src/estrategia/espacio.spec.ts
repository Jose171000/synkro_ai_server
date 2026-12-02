import { armarHilos, enlaceValido, limpiarColina, MAXIMO_DE_ARCHIVO, nombreDeArchivo, textoLimpio, tocaAvisar, validarArchivo } from './espacio';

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

describe('archivos de los documentos', () => {
    const con = (...bytes: number[]) => Buffer.from([...bytes, 1, 2, 3, 4]);
    const PDF = con(0x25, 0x50, 0x44, 0x46);
    const ZIP = con(0x50, 0x4b, 0x03, 0x04);

    it('acepta un archivo que de verdad es lo que dice su extensión, con el tipo que corresponde', () => {
        expect(validarArchivo(PDF, 'Auditoría inicial.pdf')).toEqual({ nombre: 'Auditoría inicial.pdf', mime: 'application/pdf' });
        expect(validarArchivo(ZIP, 'Ventas.XLSX').mime).toContain('spreadsheetml');
        expect(validarArchivo(con(0xd0, 0xcf, 0x11, 0xe0), 'viejo.xls').mime).toBe('application/vnd.ms-excel');
        expect(validarArchivo(con(0xff, 0xd8, 0xff), 'foto.jpeg').mime).toBe('image/jpeg');
        expect(validarArchivo(Buffer.from('a,b\n1,2'), 'datos.csv').mime).toBe('text/csv');
    });

    it('rechaza lo que no es lo que dice, lo vacío, lo pesado y los tipos no admitidos', () => {
        expect(() => validarArchivo(Buffer.from('<script>alert(1)</script>'), 'cosa.pdf')).toThrow('no parece ser un PDF');
        expect(() => validarArchivo(PDF, 'programa.exe')).toThrow('no se admite');
        expect(() => validarArchivo(PDF, 'pagina.html')).toThrow('no se admite');
        expect(() => validarArchivo(PDF, 'sin-extension')).toThrow('no se admite');
        expect(() => validarArchivo(Buffer.alloc(0), 'a.pdf')).toThrow('vacío');
        expect(() => validarArchivo(Buffer.concat([PDF, Buffer.alloc(MAXIMO_DE_ARCHIVO)]), 'a.pdf')).toThrow('5 MB');
        expect(() => validarArchivo(con(0x25, 0x50, 0x44, 0x46, 0), 'a.txt')).toThrow('no parece');
    });

    it('limpia el nombre: sin carpetas ni caracteres raros, con tildes bien leídas y largo acotado', () => {
        expect(nombreDeArchivo(['C:', 'Users', 'Ana', 'Plantilla "final".pdf'].join(String.fromCharCode(92)))).toBe('Plantilla final.pdf');
        expect(nombreDeArchivo('../../etc/pass<wd>.txt')).toBe('passwd.txt');
        expect(nombreDeArchivo(Buffer.from('Auditoría.pdf', 'utf8').toString('latin1'))).toBe('Auditoría.pdf');
        const largo = nombreDeArchivo(`${'a'.repeat(300)}.pdf`);
        expect(largo.length).toBe(150);
        expect(largo.endsWith('.pdf')).toBe(true);
    });
});

describe('puntos de la colina', () => {
    it('recorta, redondea y acota la posición de 0 a 100, sin vacíos ni repetidos', () => {
        expect(limpiarColina([{ label: '  Catálogo  ', position: 72.6 }, { label: 'catálogo', position: 10 }, { label: '', position: 5 }, { label: 'Mapeo', position: -20 }, { label: 'Canales', position: '140' }, { label: 'Raro', position: 'x' }]))
            .toEqual([{ label: 'Catálogo', position: 73 }, { label: 'Mapeo', position: 0 }, { label: 'Canales', position: 100 }]);
    });

    it('admite como mucho seis y nada devuelve una lista vacía', () => {
        expect(limpiarColina(Array.from({ length: 9 }, (_, i) => ({ label: `P${i}`, position: i * 10 })))).toHaveLength(6);
        expect(limpiarColina(undefined)).toEqual([]);
    });
});
