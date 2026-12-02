import { CategoriasBloqueadasService, CLAVE_CATEGORIA_RETIRADA, sinCategoriaNoHabilitada } from './categorias-bloqueadas.service';
import { esCategoriaEquivocada, esCategoriaNoHabilitada } from '../sync/falabella/falabella-fields';

function armar(filas: any[] = [], productos: any[] = [], publicadas = false) {
    const repo = {
        find: jest.fn(async ({ where }: any) => filas.filter((f) => f.storeId === where.storeId)),
        findOne: jest.fn(async ({ where }: any) => filas.find((f) => f.storeId === where.storeId && f.categoryId === where.categoryId) ?? null),
        create: jest.fn((x: any) => x),
        save: jest.fn(async (x: any) => { if (!filas.includes(x)) filas.push(x); return x; }),
        delete: jest.fn(async (w: any) => { const i = filas.findIndex((f) => f.storeId === w.storeId && f.categoryId === w.categoryId); if (i >= 0) filas.splice(i, 1); }),
    };
    const categorias = { findOne: jest.fn(async () => ({ name: 'Toallas › Textil' })) };
    const qb: any = { where: () => qb, andWhere: () => qb, getMany: async () => productos };
    const prods = { createQueryBuilder: () => qb, update: jest.fn(), query: jest.fn(async (sql: string) => (sql.includes('listing_links') ? (publicadas ? [1] : []) : [{ name: 'Feligna' }])) };
    const usuarios = { find: jest.fn(async () => [{ id: 'admin' }]) };
    const avisos = { notify: jest.fn(async () => undefined) };
    return { servicio: new CategoriasBloqueadasService(repo as any, categorias as any, prods as any, usuarios as any, avisos as any), repo, prods, filas, avisos };
}

describe('categorías de Falabella que una tienda no puede usar', () => {
    it('reconoce la respuesta de Falabella y no la confunde con una categoría que no corresponde al producto', () => {
        expect(esCategoriaNoHabilitada('0: Provided category is not visible')).toBe(true);
        expect(esCategoriaNoHabilitada('El Peso del producto debe estar entre 9 kg y 27 kg para esta categoría.')).toBe(false);
        expect(esCategoriaEquivocada('0: Provided category is not visible')).toBe(false);
    });

    it('se bloquea solo para esa tienda, una sola vez, con su ruta y el motivo', async () => {
        const { servicio, repo } = armar();
        await servicio.bloquear('t1', { categoryId: '717', reason: '0: Provided category is not visible', sku: 'A' });
        await servicio.bloquear('t1', { categoryId: '717' });
        expect(repo.save).toHaveBeenCalledTimes(1);
        expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ storeId: 't1', categoryId: '717', path: 'Toallas › Textil', sku: 'A' }));
        expect(await servicio.idsDe('t1')).toEqual(new Set(['717']));
        expect(await servicio.idsDe('t2')).toEqual(new Set());
        expect(await servicio.idsDe(undefined)).toEqual(new Set());
    });

    it('si la tienda no publica en ella, un rechazo la bloquea sin avisar a nadie', async () => {
        const { servicio, avisos } = armar();
        expect(await servicio.anotarRechazo('t1', { categoryId: '717' })).toBe('bloqueada');
        expect(await servicio.idsDe('t1')).toEqual(new Set(['717']));
        expect(avisos.notify).not.toHaveBeenCalled();
    });

    it('si la tienda ya publica en ella, queda por decidir: no bloquea nada y avisa al superadmin una sola vez', async () => {
        const { servicio, avisos, filas } = armar([], [], true);
        expect(await servicio.anotarRechazo('t1', { categoryId: '2819', sku: 'A' })).toBe('por_decidir');
        expect(await servicio.anotarRechazo('t1', { categoryId: '2819', sku: 'B' })).toBe('por_decidir');
        expect(await servicio.idsDe('t1')).toEqual(new Set());
        expect(avisos.notify).toHaveBeenCalledTimes(1);
        expect(avisos.notify).toHaveBeenCalledWith('admin', expect.objectContaining({ title: 'Categoría por decidir en Feligna', body: expect.stringContaining('con A') }));
        // El superadmin decide bloquearla.
        await servicio.bloquear('t1', { categoryId: '2819' });
        expect(filas).toHaveLength(1);
        expect(await servicio.idsDe('t1')).toEqual(new Set(['2819']));
        expect(await servicio.anotarRechazo('t1', { categoryId: '2819' })).toBe('bloqueada');
    });

    it('al habilitarla dice qué productos la habían perdido y quita la marca', async () => {
        const productos = [{ id: 'p', sku: 'A', name: 'Toalla', marketplaceIds: { falabella_category_id: '99' }, aiAttributes: { [CLAVE_CATEGORIA_RETIRADA]: ['717'] } }];
        const { servicio, repo, prods } = armar([{ storeId: 't1', categoryId: '717' }], productos);
        const r = await servicio.habilitar('t1', '717');
        expect(repo.delete).toHaveBeenCalledWith({ storeId: 't1', categoryId: '717' });
        expect(r.afectados).toEqual([{ id: 'p', sku: 'A', nombre: 'Toalla', categoriaActual: '99' }]);
        expect(prods.update).toHaveBeenCalledWith('p', { aiAttributes: { [CLAVE_CATEGORIA_RETIRADA]: [] } });
    });

    it('al producto se le quita solo su categoría de Falabella y se recuerda cuál era', () => {
        const r = sinCategoriaNoHabilitada({ marketplaceIds: { falabella_category_id: '717', ripley_category_id: 'R1' }, aiAttributes: { _categoriaManual: '717', brand: 'X' } }, '717');
        expect(r.ids).toEqual({ ripley_category_id: 'R1' });
        expect(r.atributos).toEqual({ brand: 'X', [CLAVE_CATEGORIA_RETIRADA]: ['717'] });
    });
});
