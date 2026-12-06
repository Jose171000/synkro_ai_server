import { codigosDe, elegirSolas, indexar, ProductoDeCatalogo, puntuar, relacionesDePlantilla, sugerir } from './relaciones-intercorp';

const catalogo: ProductoDeCatalogo[] = [
    { id: 'p1', sku: '23050107', name: 'Cámara Digital para Niños con Impresión Térmica', variantValues: { Color: 'Rosado' }, price: 130 },
    { id: 'p2', sku: '23050108', name: 'Cámara Digital para Niños con Impresión Térmica', variantValues: { Color: 'Azul' }, price: 130 },
    { id: 'p3', sku: 'AUD-550-BG', name: 'Audífonos Somostel SMS-I550SC Beige', price: 55 },
    { id: 'p4', sku: 'AUD-550-NG', name: 'Audífonos Somostel SMS-I550SC Negro', price: 55 },
    { id: 'p5', sku: 'AUD-700', name: 'Audífonos Somostel SMS-700X Beige', price: 80 },
    { id: 'p6', sku: 'LAMP-1', name: 'Lámpara LED de escritorio', price: 40, ean: '7750000000011' },
];
const indice = indexar(catalogo);

describe('Intercorp: sugerencias para relacionar', () => {
    it('el mismo código (EAN, GTIN o SKU) es seguro', () => {
        const s = sugerir({ externalId: 'i1', upc: '7750000000011', title: 'Algo con otro nombre' }, indice);
        expect(s[0]).toMatchObject({ sku: 'LAMP-1', puntaje: 1, motivo: 'Mismo código (UPC/EAN)' });
    });

    it('el color separa las variantes del mismo producto', () => {
        const s = sugerir({ externalId: 'i2', upc: '2026101400001', title: 'Cámara Digital Instantánea para Niños con Impresión Térmica, Pantalla HD y Juegos - Rosado', price: 130 }, indice);
        expect(s[0].sku).toBe('23050107');
        expect(s[0].puntaje).toBeGreaterThan(s[1]?.puntaje ?? 0);
    });

    it('el mismo modelo pesa más que el nombre; otro modelo se descarta', () => {
        const s = sugerir({ externalId: 'i3', upc: '2026101400012', title: 'Audífonos Gamer Inalámbricos Somostel SMS-i550SC Bluetooth 5.3 - Beige', price: 52 }, indice);
        expect(s[0]).toMatchObject({ sku: 'AUD-550-BG' });
        expect(s[0].motivo).toContain('SMS');
        expect(s[0].puntaje).toBeGreaterThanOrEqual(0.6);
        expect(s.find((x) => x.sku === 'AUD-700')?.puntaje ?? 0).toBeLessThan(0.35);
    });

    it('siempre hay alguna opción si comparten palabras, aunque sea poco segura', () => {
        const s = sugerir({ externalId: 'i4', upc: 'X', title: 'Lámpara colgante de techo' }, indice);
        expect(s[0].sku).toBe('LAMP-1');
        expect(s[0].puntaje).toBeLessThan(0.6);
    });

    it('sin nada en común no sugiere', () => {
        expect(sugerir({ externalId: 'i5', upc: 'X', title: 'Zapatillas running' }, indice)).toEqual([]);
    });

    it('códigos de modelo: mezclan letras y números, los números solos no', () => {
        expect([...codigosDe('Somostel SMS-i550SC Bluetooth 5.3 500g')]).toEqual(expect.arrayContaining(['smsi550sc', 'i550sc', '500g']));
        expect(codigosDe('Bluetooth 5.3').size).toBe(0);
    });

    it('un precio muy distinto resta', () => {
        const base = { id: 'x', sku: 'X', name: 'Taza cerámica blanca' };
        const cerca = puntuar({ externalId: 'a', upc: '', title: 'Taza cerámica blanca', price: 20 }, { ...base, price: 21 }).puntaje;
        const lejos = puntuar({ externalId: 'a', upc: '', title: 'Taza cerámica blanca', price: 20 }, { ...base, price: 90 }).puntaje;
        expect(cerca).toBeGreaterThan(lejos);
    });
});

describe('Intercorp: elegir solas', () => {
    it('elige la segura y no repite un producto de Synkro en dos de Intercorp', () => {
        const sug = (sku: string, productId: string, puntaje: number) => ({ productId, sku, nombre: sku, imagen: null, precio: null, puntaje, motivo: '' });
        const elegidas = elegirSolas(new Map([
            ['a', [sug('S1', 'p1', 0.9)]],
            ['b', [sug('S1', 'p1', 0.7)]],
            ['c', [sug('S2', 'p2', 0.65), sug('S3', 'p3', 0.62)]], // dudosa: la segunda está muy cerca
            ['d', [sug('S4', 'p4', 0.4)]], // poco segura
            ['e', [sug('S5', 'p5', 1)]],
        ]));
        expect(Object.fromEntries(elegidas)).toEqual({ a: 'S1', e: 'S5' });
    });
});

describe('Intercorp: plantilla', () => {
    const productos = [
        { externalId: '100', upc: '2026101400001', title: 'A' },
        { externalId: '200', upc: '2026101400002', title: 'B' },
        { externalId: '300', upc: '2026101400003', title: 'C' },
        { externalId: '400', upc: '2026101400004', title: 'D' },
    ];

    it('lee enlazar, crear nuevo y no importar; con SKU y sin acción entiende enlazar; vacío queda sin decidir', () => {
        const { relaciones, errores } = relacionesDePlantilla([
            { upc: '2026101400001', sku_synkro: 'S1', accion: 'Enlazar' },
            { upc: 2026101400002, sku_synkro: 'S2' },
            { upc: '2026101400003', accion: 'Crear nuevo' },
            { id_intercorp: '400', accion: 'No importar' },
        ], productos);
        expect(errores).toEqual([]);
        expect(relaciones).toEqual([
            { externalId: '100', accion: 'enlazar', sku: 'S1' },
            { externalId: '200', accion: 'enlazar', sku: 'S2' },
            { externalId: '300', accion: 'crear', sku: null },
            { externalId: '400', accion: 'omitir', sku: null },
        ]);
    });

    it('explica los errores: UPC ajeno, acción inválida, enlazar sin SKU y repetidos', () => {
        const { relaciones, errores } = relacionesDePlantilla([
            { upc: '999', sku_synkro: 'S9' },
            { upc: '2026101400001', accion: 'Borrar' },
            { upc: '2026101400002', accion: 'Enlazar' },
            { upc: '2026101400003', sku_synkro: 'S3' },
            { upc: '2026101400003', sku_synkro: 'S4' },
            { upc: '2026101400004' },
        ], productos);
        expect(relaciones).toEqual([{ externalId: '300', accion: 'enlazar', sku: 'S3' }]);
        expect(errores).toHaveLength(4);
    });
});

describe('Intercorp: color por la letra del SKU', () => {
    const parlantes: ProductoDeCatalogo[] = [
        { id: 'm', sku: '230020112-M', name: 'Mini parlante inalámbrico magnético Somostel', price: 60 },
        { id: 'n', sku: '230020112-N', name: 'Mini parlante inalámbrico magnético Somostel', price: 60 },
        { id: 'a', sku: '23020112-A', name: 'Mini parlante inalámbrico magnético Somostel', price: 60 },
        { id: 'v', sku: '23020112-V', name: 'Mini parlante inalámbrico magnético Somostel', price: 60 },
        { id: 'base', sku: '23020112', name: 'Mini parlante inalámbrico magnético Somostel', price: 60 },
    ];
    const idx = indexar(parlantes);
    const titulo = (color: string) => `Mini Parlante Inalámbrico Magnético Bluetooth Somostel DY100 - ${color}`;

    it('el Azul va con el SKU que termina en A, y queda elegido solo', () => {
        const s = sugerir({ externalId: 'az', upc: '1', title: titulo('Azul'), price: 60 }, idx);
        expect(s[0].sku).toBe('23020112-A');
        expect(s[0].motivo).toContain('letra del SKU');
        expect(Object.fromEntries(elegirSolas(new Map([['az', s]])))).toEqual({ az: '23020112-A' });
    });

    it('Morado → M y Verde → V', () => {
        expect(sugerir({ externalId: 'mo', upc: '1', title: titulo('Morado'), price: 60 }, idx)[0].sku).toBe('230020112-M');
        expect(sugerir({ externalId: 've', upc: '1', title: titulo('Verde'), price: 60 }, idx)[0].sku).toBe('23020112-V');
    });

    it('Negro y Naranja empiezan con N: se sugiere pero no se elige solo si hay duda', () => {
        const s = sugerir({ externalId: 'ne', upc: '1', title: titulo('Negro'), price: 60 }, idx);
        expect(s[0].sku).toBe('230020112-N');
    });

    it('el color en los atributos manda sobre la letra', () => {
        const conColor = indexar([
            { id: 'x', sku: 'P-1', name: 'Mini parlante magnético Somostel', color: 'Azul' },
            { id: 'y', sku: 'P-2', name: 'Mini parlante magnético Somostel', color: 'Negro' },
        ]);
        expect(sugerir({ externalId: 'az', upc: '1', title: titulo('Azul') }, conColor)[0].sku).toBe('P-1');
    });
});
