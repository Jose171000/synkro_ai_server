import { RetiroMasivoService } from './retiro-masivo.service';

const cuenta = (id: string) => ({ id, label: 'Cuenta ' + id });
const enlace = (id: string, marketplace: string, extra: Record<string, any> = {}, producto: Record<string, any> = {}) => ({
    id, marketplace, syncStatus: 'published', pausedByUser: false, externalId: 'X-' + id, variationId: null,
    connection: cuenta('c-' + marketplace), product: { id: 'p-' + id, sku: 'SKU-' + id, name: 'Producto ' + id, importedFrom: null, ...producto }, ...extra,
});

function armar(enlaces: any[]) {
    const repo = { find: jest.fn(async () => enlaces), save: jest.fn(async (e) => e) };
    const tiendas = { findOne: jest.fn(async () => ({ name: 'Kassari Import' })) };
    const acciones = { aplicarAEnlaces: jest.fn(async (ls: any[]) => ({ results: ls.map((e) => ({ linkId: e.id, ok: true, message: 'Listo' })) })) };
    const falabella = { productRemove: jest.fn(async () => 'feed-1'), updateStock: jest.fn(async () => 'feed-2') };
    const sync = { getFalabellaCredentials: jest.fn(async () => ({})), registrarFeedFalabella: jest.fn(async () => undefined), falabellaOperatorCode: 'fape' };
    const avisos = { notify: jest.fn(async () => undefined) };
    const cola = { getJobs: jest.fn(async () => [] as any[]), add: jest.fn(async () => ({ id: 't1' })) };
    const servicio = new RetiroMasivoService(repo as any, tiendas as any, acciones as any, falabella as any, sync as any, avisos as any, cola as any);
    return { servicio, acciones, falabella, cola, repo };
}
const scope = { userId: 'u', storeId: 's' } as any;
const pedido = (extra: Record<string, any> = {}) => ({ accion: 'remove' as const, connectionIds: ['c-falabella', 'c-mercadolibre', 'c-woocommerce'], ...extra });

describe('retiro masivo', () => {
    it('por defecto no toca lo importado del canal, ni lo excluido, ni las cuentas no elegidas, ni lo ya quitado', async () => {
        const { servicio } = armar([
            enlace('1', 'falabella'),
            enlace('2', 'falabella', {}, { importedFrom: 'falabella' }),
            enlace('3', 'falabella'),
            enlace('4', 'ripley'),
            enlace('5', 'falabella', { syncStatus: 'removed' }),
        ]);
        const r = await servicio.elegir('s', pedido({ excluirProductIds: ['p-3'] }));
        expect(r.elegidos.map((e) => e.id)).toEqual(['1']);
        expect((await servicio.elegir('s', pedido({ incluirImportados: true }))).elegidos.map((e) => e.id)).toEqual(['1', '2', '3']);
    });

    it('pausar solo alcanza a lo publicado', async () => {
        const { servicio } = armar([enlace('1', 'falabella'), enlace('2', 'falabella', { syncStatus: 'error' }), enlace('3', 'falabella', { pausedByUser: true })]);
        expect((await servicio.elegir('s', pedido({ accion: 'pause' }))).elegidos.map((e) => e.id)).toEqual(['1']);
    });

    it('no cierra una publicación de Mercado Libre si arrastraría una variante no elegida', async () => {
        const { servicio } = armar([
            enlace('1', 'mercadolibre', { externalId: 'MPE1', variationId: 'v1' }),
            enlace('2', 'mercadolibre', { externalId: 'MPE1', variationId: 'v2' }, { importedFrom: 'mercadolibre' }),
        ]);
        const r = await servicio.elegir('s', pedido());
        expect(r.elegidos).toEqual([]);
        expect(r.descartados[0].motivo).toContain('Comparte publicación');
    });

    it('para empezar hay que escribir el nombre de la tienda, y no se lanzan dos a la vez', async () => {
        const { servicio, cola } = armar([enlace('1', 'falabella')]);
        await expect(servicio.iniciar(scope, pedido(), 'otra')).rejects.toThrow('escribe el nombre');
        await expect(servicio.iniciar(scope, pedido(), ' kassari import ')).resolves.toEqual({ id: 't1', total: 1 });
        cola.getJobs.mockResolvedValue([{ data: { storeId: 's' } }]);
        await expect(servicio.iniciar(scope, pedido(), 'Kassari Import')).rejects.toThrow('Ya hay un retiro');
    });

    it('Falabella sale en un envío por tanda; las variantes de Mercado Libre, en una llamada; los fallos quedan anotados', async () => {
        const falabellas = Array.from({ length: 60 }, (_, i) => enlace('f' + i, 'falabella'));
        const { servicio, falabella, acciones } = armar([
            ...falabellas,
            enlace('m1', 'mercadolibre', { externalId: 'MPE1', variationId: 'v1' }),
            enlace('m2', 'mercadolibre', { externalId: 'MPE1', variationId: 'v2' }),
            enlace('w1', 'woocommerce'),
        ]);
        acciones.aplicarAEnlaces.mockImplementation(async (ls: any[]) => ({ results: ls.map((e) => ({ linkId: e.id, ok: e.marketplace !== 'woocommerce', message: 'la tienda no responde' })) }));
        const a = await servicio.ejecutar({ ...pedido({ wooDefinitivo: true }), storeId: 's', userId: 'u' });
        expect(falabella.productRemove).toHaveBeenCalledTimes(2);
        expect(falabellas.every((e) => e.syncStatus === 'removed')).toBe(true);
        expect(acciones.aplicarAEnlaces).toHaveBeenCalledTimes(2);
        expect(acciones.aplicarAEnlaces).toHaveBeenCalledWith(expect.anything(), 'remove', { wooDefinitivo: true });
        expect(a).toMatchObject({ total: 63, hechos: 63, bien: 62 });
        expect(a.fallos).toEqual([{ sku: 'SKU-w1', canal: 'WooCommerce', cuenta: 'Cuenta c-woocommerce', motivo: 'la tienda no responde' }]);
    });
});
