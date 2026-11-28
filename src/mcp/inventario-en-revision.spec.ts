import { SyncService } from '../sync/sync.service';

/** Lo que pide un asistente espera aprobación aunque la tienda tenga el modo revisión apagado. */
describe('updateInventory con siempreRevision', () => {
    function montar(modoRevision: boolean) {
        const product = { id: 'p1', price: 10, stock: 5 };
        const falso: any = {
            findScopedProduct: jest.fn().mockResolvedValue(product),
            listingLinkRepository: { find: jest.fn().mockResolvedValue([{ marketplace: 'falabella', connection: { id: 'c1' } }]) },
            changeRequests: { isReviewMode: jest.fn().mockResolvedValue(modoRevision), createFromInventory: jest.fn().mockResolvedValue([{ id: 'r1' }]) },
            productRepository: { save: jest.fn() },
            syncQueue: { add: jest.fn() },
        };
        const llamar = (opciones?: { siempreRevision?: boolean }) =>
            SyncService.prototype.updateInventory.call(falso, { userId: 'u1', storeId: 's1' }, 'p1', { price: 20 }, opciones) as Promise<any>;
        return { falso, product, llamar };
    }

    it('con el modo revisión apagado, no toca el producto ni los canales', async () => {
        const { falso, product, llamar } = montar(false);
        await expect(llamar({ siempreRevision: true })).resolves.toMatchObject({ pending: 1 });
        expect(falso.changeRequests.createFromInventory).toHaveBeenCalled();
        expect(falso.productRepository.save).not.toHaveBeenCalled();
        expect(falso.syncQueue.add).not.toHaveBeenCalled();
        expect(product.price).toBe(10);
    });

    it('sin la opción, la app sigue igual que antes', async () => {
        const { falso, llamar } = montar(false);
        await llamar();
        expect(falso.productRepository.save).toHaveBeenCalled();
        expect(falso.syncQueue.add).toHaveBeenCalledWith('inventory', expect.objectContaining({ productId: 'p1', conPrecio: true }));
        expect(falso.changeRequests.createFromInventory).not.toHaveBeenCalled();
    });
});
