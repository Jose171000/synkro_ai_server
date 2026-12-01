import { varianteDe, variantesVendidas } from './variante-vendida';

describe('variante de un SKU vendido', () => {
    it('manda la variante del catálogo; si no está agrupado, la de la venta, con «Size» como «Talla»', () => {
        expect(varianteDe({ Color: 'Gris', Talla: 'Queen' }, 'Color: Negro')).toBe('Color: Gris · Talla: Queen');
        expect(varianteDe(null, 'Color: Blanco · Size: 1,5 plazas')).toBe('Color: Blanco · Talla: 1,5 plazas');
        expect(varianteDe(null, 'Size: M')).toBe('Talla: M');
        expect(varianteDe(null, '  ')).toBeNull();
    });

    it('lee la venta más reciente de cada SKU sin distinguir mayúsculas; sin SKU o con error no inventa nada', async () => {
        const repo = { query: jest.fn(async () => [{ sku: 'pir-1', variant: 'Color: Gris' }]) };
        const r = await variantesVendidas(repo, 's1', ['PIR-1', ' pir-1 ', null]);
        expect(repo.query).toHaveBeenCalledWith(expect.stringContaining('marketplace_orders'), ['s1', ['pir-1']]);
        expect(r.get('pir-1')).toBe('Color: Gris');
        expect((await variantesVendidas(repo, 's1', [])).size).toBe(0);
        expect((await variantesVendidas({ query: async () => { throw new Error('x'); } }, 's1', ['a'])).size).toBe(0);
    });
});
