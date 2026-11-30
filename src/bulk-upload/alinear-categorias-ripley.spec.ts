import { AlinearCategoriasRipley } from './alinear-categorias-ripley';

const bolso = (id: string, categoria: string | null, extra: Record<string, any> = {}) => ({
    id, sku: id.toUpperCase(), name: 'Bolso de playa ' + id, description: '',
    marketplaceIds: categoria ? { ripley_category_id: categoria } : {}, aiAttributes: { ripley_attributes: { viejo: 'x' }, ...extra },
});

function armarServicio(productos: any[], propuestas: { indice: number; categoriaId: string }[], veredicto: any = { ok: true }) {
    const repo = { find: jest.fn(async () => productos), save: jest.fn(async (p) => p), update: jest.fn(), findOne: jest.fn() };
    const products = { prepararParaRipley: jest.fn(async () => ({})) };
    const ai = { igualarCategorias: jest.fn(async () => propuestas), verificarCategoria: jest.fn(async () => veredicto) };
    const catalogo = { rutaDe: jest.fn(async (id: string) => 'Ruta ' + id) };
    const servicio = new AlinearCategoriasRipley(repo as any, products as any, ai as any, catalogo as any);
    return { servicio, repo, products, ai };
}
const scope = { userId: 'u', storeId: 's' };

describe('igualar categorías de Ripley al terminar una carga', () => {
    it('el que no tiene categoría y el que tiene otra adoptan la de sus parecidos y se vuelven a llenar sus atributos', async () => {
        const productos = [bolso('a', 'BOLSOS'), bolso('b', 'BOLSOS'), bolso('c', null), bolso('d', 'ROPA')];
        const { servicio, products } = armarServicio(productos, [{ indice: 2, categoriaId: 'BOLSOS' }, { indice: 3, categoriaId: 'BOLSOS' }]);
        expect(await servicio.alinear(scope, ['a', 'b', 'c', 'd'])).toEqual(['C', 'D']);
        expect(productos[3].marketplaceIds).toMatchObject({ ripley_category_id: 'BOLSOS', ripley_category_path: 'Ruta BOLSOS' });
        expect(productos[3].aiAttributes).not.toHaveProperty('ripley_attributes');
        expect(products.prepararParaRipley).toHaveBeenCalledTimes(2);
    });

    it('sin una categoría compartida por dos productos no se pregunta ni se cambia nada', async () => {
        const { servicio, ai } = armarServicio([bolso('a', 'BOLSOS'), bolso('b', null)], []);
        expect(await servicio.alinear(scope, ['a', 'b'])).toEqual([]);
        expect(ai.igualarCategorias).not.toHaveBeenCalled();
    });

    it('si la verificación no la acepta, o no está segura, se queda como estaba', async () => {
        for (const veredicto of [{ ok: false }, { ok: true, incierta: true }]) {
            const productos = [bolso('a', 'BOLSOS'), bolso('b', 'BOLSOS'), bolso('c', 'ROPA')];
            const { servicio, repo } = armarServicio(productos, [{ indice: 2, categoriaId: 'BOLSOS' }], veredicto);
            expect(await servicio.alinear(scope, ['a', 'b', 'c'])).toEqual([]);
            expect(repo.save).not.toHaveBeenCalled();
        }
    });

    it('lo ya enviado a Ripley no se toca', async () => {
        const productos = [bolso('a', 'BOLSOS'), bolso('b', 'BOLSOS'), bolso('c', 'ROPA', { ripley_envio: { importId: 1 } })];
        const { servicio, repo } = armarServicio(productos, [{ indice: 2, categoriaId: 'BOLSOS' }]);
        expect(await servicio.alinear(scope, ['a', 'b', 'c'])).toEqual([]);
        expect(repo.save).not.toHaveBeenCalled();
    });

    it('si falla el llenado de atributos, el producto vuelve a como estaba', async () => {
        const productos = [bolso('a', 'BOLSOS'), bolso('b', 'BOLSOS'), bolso('c', 'ROPA')];
        const { servicio, repo, products } = armarServicio(productos, [{ indice: 2, categoriaId: 'BOLSOS' }]);
        products.prepararParaRipley.mockRejectedValue(new Error('sin IA'));
        expect(await servicio.alinear(scope, ['a', 'b', 'c'])).toEqual([]);
        expect(repo.update).toHaveBeenCalledWith('c', { marketplaceIds: { ripley_category_id: 'ROPA' }, aiAttributes: { ripley_attributes: { viejo: 'x' } } });
    });
});
