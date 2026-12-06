import { EcommerceSyncService } from './ecommerce-sync.service';

describe('Intercorp: los datos del producto en Intercorp se guardan al importar', () => {
    const servicio = () => {
        const s: any = Object.create(EcommerceSyncService.prototype);
        s.products = { update: jest.fn(async () => undefined) };
        return s as any;
    };
    const fila: any = {
        sku: '2026101400012', title: 'Audífonos X1 - Beige', brand: 'SOMOS', categoryCode: 'c1', categoryLabel: 'Tecnología/Audio/Audífonos Bluetooth',
        contenido: { name: 'Audífonos X1 - Beige', description: '<p>Hola</p>', brand: 'SOMOS', atributos: { Color: 'Beige', Garantía: '6 meses' } },
    };

    it('categoría con su ruta, nombre, marca, descripción y atributos de Intercorp', async () => {
        const s = servicio();
        const product: any = { id: 'p1', sku: 'S1', marketplaceIds: { falabella_category_id: '9' }, aiAttributes: { ean: '2026101400012' } };
        await s.guardarDatosDeIntercorp(product, fila);
        expect(product.marketplaceIds).toEqual({ falabella_category_id: '9', intercorp_category_id: 'c1', intercorp_category_path: 'Tecnología/Audio/Audífonos Bluetooth' });
        expect(product.aiAttributes.intercorp).toEqual({ name: 'Audífonos X1 - Beige', brand: 'SOMOS', description: '<p>Hola</p>' });
        expect(product.aiAttributes.intercorp_attributes).toEqual({ Color: 'Beige', Garantía: '6 meses' });
        expect(product.aiAttributes.ean).toBe('2026101400012');
    });

    it('lo que Synkro ya tiene manda, y sin nada nuevo no escribe', async () => {
        const s = servicio();
        const product: any = {
            id: 'p1', marketplaceIds: { intercorp_category_id: 'otra' },
            aiAttributes: { intercorp: { name: 'Mi nombre', brand: 'SOMOS', description: 'x' }, intercorp_attributes: { Color: 'Negro', Garantía: '1 año' } },
        };
        await s.guardarDatosDeIntercorp(product, fila);
        expect(s.products.update).not.toHaveBeenCalled();
        expect(product.marketplaceIds.intercorp_category_id).toBe('otra');
        expect(product.aiAttributes.intercorp_attributes.Color).toBe('Negro');
    });
});
