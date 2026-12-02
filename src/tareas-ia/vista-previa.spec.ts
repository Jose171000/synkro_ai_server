import { armarItem, FichaDeProducto, LIMITES, resumenDeAlcance } from './vista-previa';

const ficha = (extra: Partial<FichaDeProducto> = {}): FichaDeProducto => ({ id: 'p1', sku: 'SAN-1', name: 'Sandalia Brisa', price: 129, salePrice: null, stock: 5, vinculos: [], ...extra });
const enCanal = (marketplace: string, estado = 'published', precioPropio: number | null = null) => ({ marketplace, estado, deLaTienda: true, precioPropio });

describe('qué pasaría con un producto', () => {
    it('precio: sin canales se guarda al momento; publicado queda en Revisión; con precio propio se avisa', () => {
        const libre = armarItem('precio', { cambio: { tipo: 'porcentaje', valor: 10 } }, ficha());
        expect(libre).toMatchObject({ antes: 'S/ 129.00', despues: 'S/ 141.90', destino: 'inmediato' });
        const publicado = armarItem('precio', { cambio: { tipo: 'porcentaje', valor: -10 } }, ficha({ vinculos: [enCanal('falabella', 'published', 119)] }));
        expect(publicado).toMatchObject({ despues: 'S/ 116.10', destino: 'revision', aviso: expect.stringContaining('precio propio') });
        expect(armarItem('precio', { cambio: { tipo: 'fijo', valor: 99 } }, ficha())).toMatchObject({ despues: 'S/ 99.00', destino: 'inmediato' });
    });

    it('precio: no se toca lo que se está publicando, lo que ya tiene ese precio ni lo que quedaría en cero', () => {
        expect(armarItem('precio', { cambio: { tipo: 'fijo', valor: 99 } }, ficha({ vinculos: [enCanal('falabella', 'publishing')] }))).toMatchObject({ destino: 'no', motivo: expect.stringContaining('publicando') });
        expect(armarItem('precio', { cambio: { tipo: 'fijo', valor: 129 } }, ficha())).toMatchObject({ destino: 'no', motivo: 'Ya tiene ese precio.' });
        expect(armarItem('precio', { cambio: { tipo: 'porcentaje', valor: -100 } }, ficha())).toMatchObject({ destino: 'no' });
        expect(armarItem('precio', { cambio: { tipo: 'fijo', valor: 99 } }, ficha({ price: null }))).toMatchObject({ destino: 'no' });
    });

    it('descuento: calcula el precio, respeta el máximo y avisa de los límites de Mercado Libre', () => {
        const ok = armarItem('descuento', { porcentaje: 10, hasta: '2026-12-31' }, ficha(), '2026-12-01');
        expect(ok).toMatchObject({ antes: 'S/ 129.00', destino: 'inmediato' });
        expect(ok.despues).toBe('S/ 116.10 (10 %, hasta 2026-12-31)');
        const demasiado = armarItem('descuento', { porcentaje: LIMITES.descuentoMaximo + 5, hasta: '2026-12-31' }, ficha(), '2026-12-01');
        expect(demasiado).toMatchObject({ destino: 'no', motivo: expect.stringContaining(`máximo por tarea es ${LIMITES.descuentoMaximo} %`) });
        const porPrecio = armarItem('descuento', { precioConDescuento: 60, hasta: '2026-12-31' }, ficha(), '2026-12-01');
        expect(porPrecio).toMatchObject({ destino: 'no', motivo: expect.stringContaining('máximo') });
        const meli = armarItem('descuento', { porcentaje: 3, hasta: '2026-12-31' }, ficha({ vinculos: [enCanal('mercadolibre')] }), '2026-12-01');
        expect(meli).toMatchObject({ destino: 'revision', aviso: expect.stringContaining('5 % y 80 %') });
    });

    it('descuento: sin fecha de fin no se hace, y un canal sin descuentos lo frena', () => {
        expect(armarItem('descuento', { porcentaje: 10 }, ficha(), '2026-12-01')).toMatchObject({ destino: 'no', motivo: expect.stringContaining('fecha de fin') });
        expect(armarItem('descuento', { porcentaje: 10, hasta: '2026-12-31' }, ficha({ vinculos: [enCanal('amazon')] }), '2026-12-01')).toMatchObject({ destino: 'no', motivo: expect.stringContaining('descuentos') });
    });

    it('quitar un descuento: solo si hay uno; Falabella avisa', () => {
        expect(armarItem('descuento', { quitar: true }, ficha())).toMatchObject({ destino: 'no', motivo: 'No tiene descuento.' });
        expect(armarItem('descuento', { quitar: true }, ficha({ salePrice: 100 }))).toMatchObject({ antes: 'S/ 100.00', despues: 'S/ 129.00', destino: 'inmediato' });
        expect(armarItem('descuento', { quitar: true }, ficha({ salePrice: 100, vinculos: [enCanal('falabella')] }))).toMatchObject({ destino: 'revision', aviso: expect.stringContaining('Seller Center') });
    });

    it('apagar y prender actúan al momento solo donde corresponde', () => {
        expect(armarItem('apagar', {}, ficha({ vinculos: [enCanal('falabella'), enCanal('ripley', 'paused')] }))).toMatchObject({ antes: 'A la venta en falabella', despues: 'Pausado', destino: 'inmediato' });
        expect(armarItem('apagar', {}, ficha())).toMatchObject({ destino: 'no', motivo: expect.stringContaining('No está publicado') });
        expect(armarItem('prender', {}, ficha({ vinculos: [enCanal('ripley', 'paused')] }))).toMatchObject({ antes: 'Pausado en ripley', despues: 'A la venta', destino: 'inmediato' });
        expect(armarItem('prender', {}, ficha({ vinculos: [enCanal('ripley')] }))).toMatchObject({ destino: 'no' });
    });

    it('stock: poner, sumar y restar; sin canales se guarda y publicado queda en Revisión', () => {
        expect(armarItem('stock', { stock: { tipo: 'fijo', valor: 20 } }, ficha())).toMatchObject({ antes: '5 unidades', despues: '20 unidades', destino: 'inmediato', antesStock: 5, nuevoStock: 20 });
        expect(armarItem('stock', { stock: { tipo: 'sumar', valor: 10 } }, ficha())).toMatchObject({ despues: '15 unidades', nuevoStock: 15 });
        expect(armarItem('stock', { stock: { tipo: 'restar', valor: 2 } }, ficha({ vinculos: [enCanal('falabella')] }))).toMatchObject({ despues: '3 unidades', destino: 'revision' });
        expect(armarItem('stock', { stock: { tipo: 'fijo', valor: 1 } }, ficha())).toMatchObject({ despues: '1 unidad' });
    });

    it('stock: no baja de cero, no pasa el máximo y no toca lo que ya está así o lo que se está publicando', () => {
        const resta = armarItem('stock', { stock: { tipo: 'restar', valor: 9 } }, ficha());
        expect(resta).toMatchObject({ despues: '0 unidades', nuevoStock: 0, aviso: expect.stringContaining('quedaría en 0') });
        expect(armarItem('stock', { stock: { tipo: 'sumar', valor: LIMITES.stockMaximo } }, ficha())).toMatchObject({ nuevoStock: LIMITES.stockMaximo, aviso: expect.stringContaining('máximo') });
        expect(armarItem('stock', { stock: { tipo: 'fijo', valor: 5 } }, ficha())).toMatchObject({ destino: 'no', motivo: 'Ya tiene ese stock.' });
        expect(armarItem('stock', { stock: { tipo: 'sumar', valor: 3 } }, ficha({ vinculos: [enCanal('falabella', 'publishing')] }))).toMatchObject({ destino: 'no', antes: '5 unidades', motivo: expect.stringContaining('publicando') });
        expect(armarItem('stock', { stock: { tipo: 'fijo', valor: 0 } }, ficha({ stock: 0 }))).toMatchObject({ destino: 'no' });
    });

    it('resume el alcance de toda la tarea', () => {
        const items = [
            armarItem('precio', { cambio: { tipo: 'fijo', valor: 99 } }, ficha()),
            armarItem('precio', { cambio: { tipo: 'fijo', valor: 99 } }, ficha({ vinculos: [enCanal('falabella')] })),
            armarItem('precio', { cambio: { tipo: 'fijo', valor: 129 } }, ficha()),
        ];
        expect(resumenDeAlcance('precio', items)).toBe('3 productos: 1 se guarda al momento (no está en ningún canal); 1 queda pendiente en Marketplaces → Revisión hasta que una persona lo apruebe; 1 no se toca.');
    });
});

describe('renombrar y completar con IA', () => {
    const sinCanal = ficha({ name: 'Sandalia Brisa', vinculos: [] });

    it('agrega al principio o al final sin repetir y sin pasarse del largo', () => {
        expect(armarItem('renombrar', { nombre: { tipo: 'final', texto: 'Verano 2026' } }, sinCanal)).toMatchObject({ antes: 'Sandalia Brisa', despues: 'Sandalia Brisa Verano 2026', destino: 'inmediato', antesNombre: 'Sandalia Brisa', nuevoNombre: 'Sandalia Brisa Verano 2026' });
        expect(armarItem('renombrar', { nombre: { tipo: 'inicio', texto: 'Nueva' } }, sinCanal)).toMatchObject({ despues: 'Nueva Sandalia Brisa' });
        expect(armarItem('renombrar', { nombre: { tipo: 'final', texto: 'brisa' } }, sinCanal)).toMatchObject({ destino: 'no', motivo: 'El nombre ya lo tiene.' });
        expect(armarItem('renombrar', { nombre: { tipo: 'final', texto: 'x'.repeat(300) } }, sinCanal)).toMatchObject({ destino: 'no', motivo: expect.stringContaining('255') });
    });

    it('reemplaza texto sin distinguir mayúsculas, y trata los símbolos como letras', () => {
        expect(armarItem('renombrar', { nombre: { tipo: 'reemplazar', buscar: 'brisa', por: 'Coral' } }, sinCanal)).toMatchObject({ despues: 'Sandalia Coral' });
        expect(armarItem('renombrar', { nombre: { tipo: 'reemplazar', buscar: 'Sandalia', por: '' } }, sinCanal)).toMatchObject({ despues: 'Brisa' });
        expect(armarItem('renombrar', { nombre: { tipo: 'reemplazar', buscar: 'verano', por: 'x' } }, sinCanal)).toMatchObject({ destino: 'no', motivo: 'El nombre no contiene ese texto.' });
        const conSimbolos = ficha({ name: 'Polo (M) 100% algodón', vinculos: [] });
        expect(armarItem('renombrar', { nombre: { tipo: 'reemplazar', buscar: '(M)', por: '(L)' } }, conSimbolos)).toMatchObject({ despues: 'Polo (L) 100% algodón' });
        expect(armarItem('renombrar', { nombre: { tipo: 'reemplazar', buscar: '.*', por: 'x' } }, sinCanal)).toMatchObject({ destino: 'no' });
    });

    it('solo toca productos que nunca estuvieron en un canal', () => {
        const publicado = ficha({ vinculos: [enCanal('falabella')] });
        expect(armarItem('renombrar', { nombre: { tipo: 'final', texto: 'x' } }, publicado)).toMatchObject({ destino: 'no', motivo: expect.stringContaining('canal de venta') });
        expect(armarItem('contenido', {}, publicado)).toMatchObject({ destino: 'no' });
        expect(armarItem('contenido', {}, ficha({ vinculos: [enCanal('ripley', 'removed')] }))).toMatchObject({ destino: 'no' });
        expect(armarItem('contenido', {}, sinCanal)).toMatchObject({ destino: 'inmediato', despues: expect.stringContaining('vacío') });
    });

    it('resume el alcance con palabras que concuerdan', () => {
        const uno = [armarItem('renombrar', { nombre: { tipo: 'final', texto: 'x' } }, sinCanal)];
        expect(resumenDeAlcance('renombrar', uno)).toBe('1 producto: 1 se renombra al momento.');
        expect(resumenDeAlcance('contenido', [...uno, ...uno])).toBe('2 productos: 2 se completan con IA (tardan cerca de un minuto cada uno).');
    });
});
