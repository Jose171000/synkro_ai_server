import { ProductsService } from '../../products/products.service';
import { IntercorpPublicacionService } from './intercorp-publicacion.service';

describe('UPC: se busca al crear con IA (todos los productos)', () => {
    const aplicar = (product: any, aiContent: any) => (Object.create(ProductsService.prototype) as ProductsService).applyAiContent(product, aiContent);

    it('el leído en la foto queda como EAN con su origen', () => {
        const p: any = { name: 'Parlante', aiAttributes: {} };
        aplicar(p, { generatedListings: { falabella: { name: 'Parlante', attributes: {} } }, vision: { productType: 'parlante', barcode: '4006381333931' } });
        expect(p.aiAttributes).toMatchObject({ ean: '4006381333931', ean_origen: 'foto' });
    });

    it('uno escrito en la descripción, si no hay foto', () => {
        const p: any = { name: 'Parlante', description: 'Parlante Bluetooth. EAN 036000291452', aiAttributes: {} };
        aplicar(p, { generatedListings: { falabella: { name: 'Parlante', attributes: {} } } });
        expect(p.aiAttributes).toMatchObject({ ean: '036000291452', ean_origen: 'texto' });
    });

    it('sin nada, no inventa uno (Intercorp lo crea al publicar)', () => {
        const p: any = { name: 'Parlante', description: 'Llámanos al 987654321', aiAttributes: {} };
        aplicar(p, { generatedListings: { falabella: { name: 'Parlante', attributes: {} } } });
        expect(p.aiAttributes.ean).toBeUndefined();
    });
});

describe('UPC: la persona lo escribe', () => {
    function construir(otro: any = null) {
        const product: any = { id: 'p1', aiAttributes: { ean: '2900000000018', ean_origen: 'generado', brand: 'X' } };
        const products: any = { save: jest.fn(async (x: any) => x), manager: { query: jest.fn(async () => (otro ? [otro] : [])) } };
        const sync: any = { findScopedProduct: jest.fn(async () => product) };
        const s = new IntercorpPublicacionService(sync, {} as any, {} as any, {} as any, products, {} as any);
        return { s, product, products };
    }
    const scope = { userId: 'u', storeId: 's' };

    it('libre de cambiarlo: queda con origen «usuario»', async () => {
        const { s, product } = construir();
        expect(await s.guardarUpc(scope, 'p1', '7750-243000123')).toEqual({ upc: '7750243000123' });
        expect(product.aiAttributes).toMatchObject({ ean: '7750243000123', ean_origen: 'usuario', brand: 'X' });
    });

    it('si otro producto de la tienda ya lo usa, no se guarda y dice cuál', async () => {
        const { s, products } = construir({ id: 'p2', name: 'Parlante Mini', sku: 'PM-1' });
        await expect(s.guardarUpc(scope, 'p1', '7750243000123')).rejects.toThrow('Parlante Mini');
        expect(products.save).not.toHaveBeenCalled();
    });

    it('vacío lo quita: Synkro vuelve a buscarlo o lo crea', async () => {
        const { s, product } = construir();
        expect(await s.guardarUpc(scope, 'p1', '')).toEqual({ upc: null });
        expect(product.aiAttributes.ean).toBeUndefined();
        expect(product.aiAttributes.ean_origen).toBeUndefined();
    });
});
