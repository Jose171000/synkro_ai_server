import { planearGruposDeTienda } from './variantes-de-tienda';
import { filasDeProductoWoo } from './woo/woo-mapping';

const polo = { id: 20, name: 'Polo', sku: 'POLO', type: 'variable', status: 'publish', images: [], attributes: [] };
const variacion = (id: number, sku: string, atributos: Record<string, string>) =>
    ({ id, sku, regular_price: '30', attributes: Object.entries(atributos).map(([name, option]) => ({ name, option })) });
const filas = (producto: any, variaciones: any[]) => filasDeProductoWoo(producto, variaciones, 'PEN').rows;

describe('variaciones de una tienda web como producto con variantes', () => {
    it('agrupa con los ejes que cambian y el SKU del producto como código', () => {
        const r = planearGruposDeTienda(filas(polo, [
            variacion(1, 'POLO-S', { Talla: 'S', Color: 'Negro' }),
            variacion(2, 'POLO-M', { Talla: 'M', Color: 'Negro' }),
        ]), 'WOO');
        expect(r.sinResolver).toEqual([]);
        expect(r.grupos).toEqual([{
            parentSku: 'POLO', name: 'Polo', origen: 'atributos', axes: [{ name: 'Talla', values: ['S', 'M'] }],
            variants: [{ sellerSku: 'POLO-S', values: { Talla: 'S' } }, { sellerSku: 'POLO-M', values: { Talla: 'M' } }],
        }]);
    });

    it('sin SKU de producto (o igual al de una variación) usa un código propio', () => {
        const vs = [variacion(1, 'A', { Talla: 'S' }), variacion(2, 'B', { Talla: 'M' })];
        expect(planearGruposDeTienda(filas({ ...polo, sku: '' }, vs), 'WOO').grupos[0].parentSku).toBe('WOO-20');
        expect(planearGruposDeTienda(filas({ ...polo, sku: 'A' }, vs), 'WOO').grupos[0].parentSku).toBe('WOO-20');
    });

    it('lo que no se puede distinguir queda sin agrupar y se explica', () => {
        const sinValor = planearGruposDeTienda(filas(polo, [variacion(1, 'A', {}), variacion(2, 'B', {})]), 'WOO');
        expect(sinValor.grupos).toEqual([]);
        expect(sinValor.sinResolver[0]).toMatchObject({ skus: ['A', 'B'], motivo: expect.stringContaining('en qué se diferencia') });
        const repetida = planearGruposDeTienda(filas(polo, [
            variacion(1, 'A', { Talla: 'S' }), variacion(2, 'B', { Talla: 's' }), variacion(3, 'C', { Talla: 'M' }),
        ]), 'WOO');
        expect(repetida.sinResolver[0].motivo).toMatch(/misma combinación/);
    });

    it('un producto simple o con una sola variación no forma grupo', () => {
        expect(planearGruposDeTienda(filas(polo, [variacion(1, 'A', { Talla: 'S' })]), 'WOO').grupos).toEqual([]);
        expect(planearGruposDeTienda(filas({ ...polo, type: 'simple', regular_price: '5' }, []), 'WOO').grupos).toEqual([]);
    });
});
