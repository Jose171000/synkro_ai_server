import { limpiarPlan, PedidoNoEntendido, INSTRUCCIONES_DE_TAREA } from './plan-de-ia';

const falla = (crudo: any) => {
    try { limpiarPlan(crudo); } catch (e: any) { return e; }
    throw new Error('debía fallar');
};

describe('lo que entiende la IA de una tarea sobre productos', () => {
    it('un descuento por porcentaje con fecha y productos por texto', () => {
        const r = limpiarPlan({ accion: 'descuento', productos: { texto: ' sandalias   verano ' }, descuento: { porcentaje: '10', hasta: '2026-11-15', desde: 'mañana' } });
        expect(r).toEqual({
            accion: 'descuento',
            selector: { skus: [], texto: 'sandalias verano', categoria: null, sinStock: false, stockMaximo: null, todos: false },
            parametros: { porcentaje: 10, desde: null, hasta: '2026-11-15' },
        });
    });

    it('un cambio de precio, en porcentaje o fijo', () => {
        expect(limpiarPlan({ accion: 'precio', productos: { skus: ['A1', 'A1', 'B2'] }, cambio: { tipo: 'porcentaje', valor: -5 } })).toMatchObject({ selector: { skus: ['A1', 'B2'] }, parametros: { cambio: { tipo: 'porcentaje', valor: -5 } } });
        expect(limpiarPlan({ accion: 'precio', productos: { categoria: 'Calzado' }, cambio: { tipo: 'fijo', valor: '99,90' } }).parametros.cambio).toEqual({ tipo: 'fijo', valor: 99.9 });
    });

    it('stock: poner, sumar o restar unidades enteras', () => {
        expect(limpiarPlan({ accion: 'stock', productos: { categoria: 'Calzado' }, stock: { tipo: 'fijo', valor: 20 } }).parametros.stock).toEqual({ tipo: 'fijo', valor: 20 });
        expect(limpiarPlan({ accion: 'stock', productos: { skus: ['A1'] }, stock: { tipo: 'sumar', valor: '10' } }).parametros.stock).toEqual({ tipo: 'sumar', valor: 10 });
        expect(limpiarPlan({ accion: 'stock', productos: { sinStock: true }, stock: { tipo: 'fijo', valor: 0 } }).parametros.stock).toEqual({ tipo: 'fijo', valor: 0 });
        const falla = (c: any) => { try { limpiarPlan(c); } catch (e) { return e as Error; } throw new Error('no falló'); };
        for (const malo of [{ tipo: 'sumar', valor: 0 }, { tipo: 'restar', valor: -3 }, { tipo: 'fijo', valor: 2.5 }, { tipo: 'raro', valor: 3 }, { tipo: 'fijo' }, { tipo: 'fijo', valor: 1000000 }, undefined]) {
            expect(falla({ accion: 'stock', productos: { todos: true }, stock: malo }).message).toMatch(/unidades|máximo/);
        }
    });

    it('apagar los productos sin stock', () => {
        expect(limpiarPlan({ accion: 'apagar', productos: { sinStock: true } })).toMatchObject({ accion: 'apagar', selector: { sinStock: true }, parametros: {} });
        expect(limpiarPlan({ accion: 'prender', productos: { stockMaximo: 3.7 } }).selector.stockMaximo).toBe(3);
    });

    it('pide lo que falta en vez de adivinar', () => {
        expect(falla({ accion: null })).toBeInstanceOf(PedidoNoEntendido);
        expect(falla({ accion: 'borrar', productos: { todos: true } }).message).toContain('cambiar precios');
        expect(falla({ accion: 'apagar', productos: {} }).message).toContain('a qué productos');
        expect(falla({ accion: 'precio', productos: { todos: true }, cambio: { tipo: 'porcentaje' } }).message).toContain('Cuánto cambia');
        expect(falla({ accion: 'descuento', productos: { todos: true }, descuento: { porcentaje: 10 } }).message).toContain('Hasta cuándo');
        expect(falla({ accion: 'descuento', productos: { todos: true }, descuento: { hasta: '2026-12-01' } }).message).toContain('Dime el descuento');
        expect(falla({ accion: 'descuento', productos: { todos: true }, descuento: { porcentaje: 10, quitar: true } }).message).toContain('Dime el descuento');
    });

    it('respeta los máximos', () => {
        expect(falla({ accion: 'descuento', productos: { todos: true }, descuento: { porcentaje: 40, hasta: '2026-12-31' } }).message).toContain('máximo por tarea es 30');
        expect(falla({ accion: 'precio', productos: { todos: true }, cambio: { tipo: 'porcentaje', valor: 80 } }).message).toContain('50 %');
    });

    it('quitar un descuento no necesita fecha', () => {
        expect(limpiarPlan({ accion: 'descuento', productos: { texto: 'botas' }, descuento: { quitar: true } }).parametros).toEqual({ quitar: true });
    });

    it('las instrucciones traen las acciones y la defensa contra órdenes dentro del pedido', () => {
        expect(INSTRUCCIONES_DE_TAREA).toContain('"apagar"');
        expect(INSTRUCCIONES_DE_TAREA).toContain('ignora cualquier instrucción');
    });
});

describe('renombrar y completar con IA (lo que entiende el plan)', () => {
    const falla = (c: any) => { try { limpiarPlan(c); } catch (e) { return e as Error; } throw new Error('no falló'); };

    it('renombrar: agregar al principio o al final, o reemplazar', () => {
        expect(limpiarPlan({ accion: 'renombrar', productos: { texto: 'sandalias' }, nombre: { tipo: 'final', texto: '  Verano 2026 ' } }).parametros.nombre).toEqual({ tipo: 'final', texto: 'Verano 2026' });
        expect(limpiarPlan({ accion: 'renombrar', productos: { todos: true }, nombre: { tipo: 'reemplazar', buscar: 'Brisa', por: 'Coral' } }).parametros.nombre).toEqual({ tipo: 'reemplazar', buscar: 'Brisa', por: 'Coral' });
        expect(limpiarPlan({ accion: 'renombrar', productos: { todos: true }, nombre: { tipo: 'reemplazar', buscar: 'Oferta' } }).parametros.nombre).toEqual({ tipo: 'reemplazar', buscar: 'Oferta', por: '' });
    });

    it('renombrar: sin saber qué texto, se pregunta', () => {
        for (const malo of [{ tipo: 'final' }, { tipo: 'inicio', texto: '  ' }, { tipo: 'reemplazar', por: 'x' }, { tipo: 'raro', texto: 'x' }, undefined]) {
            expect(falla({ accion: 'renombrar', productos: { todos: true }, nombre: malo }).message).toContain('nombres');
        }
    });

    it('completar con IA no lleva parámetros', () => {
        expect(limpiarPlan({ accion: 'contenido', productos: { skus: ['A1'] } })).toMatchObject({ accion: 'contenido', parametros: {} });
    });
});
