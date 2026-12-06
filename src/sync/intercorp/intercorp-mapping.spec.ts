import {
    costosDeIntercorp, estadoDeVentaIntercorp, fechaDeFiltroIntercorp, filasDeProductoIntercorp, normalizarCorreoDeIntercorp,
    normalizarPedidoIntercorp, ventaCuentaEnIntercorp,
} from './intercorp-mapping';

/** Un producto con la forma real de GET /products del Seller Center (datos inventados). */
const producto = (over: any = {}, sku: any = {}) => ({
    id: '1792012984810',
    name: 'Audífonos Inalámbricos X1 - Beige',
    description: '<p>Audífonos con <b>Bluetooth 5.3</b></p>',
    brand: { id: 'b1', name: 'SOMOS' },
    category: { id: 'c1', name: 'Audífonos Bluetooth', namePath: 'Tecnología/Audio/Audífonos/Audífonos Bluetooth/' },
    productSpecifications: [
        { name: 'Color', specificationFieldValues: [{ value: 'Beige' }] },
        { name: 'Garantía', specificationFieldValues: [{ value: '6 meses' }] },
        { name: 'Vacío', specificationFieldValues: [] },
    ],
    accountName: 'TIENDAPRUEBA',
    status: 'APPROVED',
    skus: [{
        id: '1792012985144',
        productId: '1792012984810',
        skuName: 'Audífonos Inalámbricos X1 - Beige',
        upc: '2026101400012',
        images: [{ imageUrl: 'https://static.sellercenter.pe/images/a.jpg' }, { imageUrl: 'http://inseguro/b.jpg' }],
        skuSpecifications: [],
        status: 'APPROVED',
        inventory: { totalQuantity: 10, reservedQuantity: 2 },
        price: { listPrice: 60, price: 52 },
        dimension: { height: 7, length: 3, weight: 500, width: 5 },
        marketplaceStatus: [{ accountName: 'oechsle', status: 'APPROVED' }],
        ...sku,
    }],
    ...over,
});

/** Un pedido con la forma real de GET /orders (forma VTEX; datos inventados). */
const pedido = (over: any = {}) => ({
    id: 'v100plzv-01',
    value: 130,
    items: [{ id: '1792012985144', productId: '1792012984810', quantity: 1, price: 130, name: 'Audífonos X1', commission: 0 }],
    clientProfileData: { email: 'cliente@ejemplo.com', firstName: 'Ana', lastName: 'Pérez ', document: '12345678', phone: '+51900000000' },
    shippingData: {
        address: { addressType: 'pickup', receiverName: 'Ana Pérez', postalCode: '150114', city: 'LIMA', state: 'Lima', country: 'PER', street: 'Av Siempre Viva', number: '', neighborhood: 'LA MOLINA', reference: 'Primer piso' },
        logisticsInfo: [{ selectedSla: 'Retiro en tienda', selectedDeliveryChannel: 'pickup-in-point', deliveryCompany: 'COURIER X', shippingEstimateDate: '2026-11-17T10:11:12' }],
    },
    creationDate: '2026-11-03T10:11:12',
    status: 'handling',
    packageAttachment: { packages: [{ courier: 'COURIER X S.A.C', trackingNumber: 'TRK1' }] },
    totals: [{ id: 'Items', value: 130 }, { id: 'Discounts', value: -10 }, { id: 'Shipping', value: 0 }],
    marketplace: { id: 'plazavea', name: 'Plaza Vea', accountName: 'plazavea' },
    paymentMethod: 'Tarjeta',
    ...over,
});

describe('Intercorp: productos', () => {
    it('un producto es una fila suelta con el UPC como código, sin variantes', () => {
        const { filas, sinSku } = filasDeProductoIntercorp(producto());
        expect(sinSku).toBe(0);
        expect(filas).toHaveLength(1);
        const f = filas[0];
        expect(f.sku).toBe('2026101400012');
        expect(f.upc).toBe('2026101400012');
        expect(f.externalId).toBe('1792012984810');
        expect(f.variationId).toBeNull();
        expect(f.variation).toBeNull();
        expect(f.regularPrice).toBe(60);
        expect(f.salePrice).toBe(52);
        expect(f.stock).toBe(8); // lo reservado no está disponible
        expect(f.status).toBe('published');
        expect(f.images).toEqual(['https://static.sellercenter.pe/images/a.jpg']);
    });

    it('trae descripción, marca, atributos, medidas (peso de gramos a kg) y categoría', () => {
        const c = filasDeProductoIntercorp(producto()).filas[0].contenido!;
        expect(c.description).toContain('Bluetooth 5.3');
        expect(c.brand).toBe('SOMOS');
        expect(c.atributos).toEqual({ Color: 'Beige', Garantía: '6 meses' });
        expect(c.medidas).toEqual({ packageWeight: 0.5, packageWidth: 5, packageLength: 3, packageHeight: 7 });
        expect(c.category).toBe('Tecnología/Audio/Audífonos/Audífonos Bluetooth');
    });

    it('la marca GENÉRICO no se importa como marca', () => {
        expect(filasDeProductoIntercorp(producto({ brand: { name: 'GENÉRICO' } })).filas[0].contenido!.brand).toBe('');
    });

    it('sin UPC no se puede enlazar', () => {
        expect(filasDeProductoIntercorp(producto({}, { upc: '' }))).toEqual({ filas: [], sinSku: 1 });
    });

    it('estado: pendiente de aprobación, rechazado', () => {
        expect(filasDeProductoIntercorp(producto({ status: 'PENDING' }, { status: 'PENDING', marketplaceStatus: [] })).filas[0].status).toBe('pending');
        expect(filasDeProductoIntercorp(producto({}, { status: 'REJECTED', marketplaceStatus: [] })).filas[0].status).toBe('error');
    });
});

describe('Intercorp: pedidos', () => {
    it('estados del portal al estado común', () => {
        expect(estadoDeVentaIntercorp('ready-for-handling')).toBe('pendiente');
        expect(estadoDeVentaIntercorp('handling')).toBe('pendiente');
        expect(estadoDeVentaIntercorp('invoiced')).toBe('enviado');
        expect(estadoDeVentaIntercorp('delivered')).toBe('entregado');
        expect(estadoDeVentaIntercorp('pending-withdrawal')).toBe('entregado');
        expect(estadoDeVentaIntercorp('retired')).toBe('entregado');
        expect(estadoDeVentaIntercorp('canceled')).toBe('cancelado');
        expect(estadoDeVentaIntercorp('in-annulment')).toBe('cancelado');
        expect(estadoDeVentaIntercorp('in-return')).toBe('devuelto');
        expect(estadoDeVentaIntercorp('payment-pending')).toBe('sin_pagar');
        expect(ventaCuentaEnIntercorp('handling')).toBe(true);
        expect(ventaCuentaEnIntercorp('canceled')).toBe(false);
        expect(ventaCuentaEnIntercorp('payment-pending')).toBe(false);
    });

    it('envío por recojo en tienda y descuento en positivo', () => {
        expect(costosDeIntercorp(pedido())).toEqual({ shippingPaid: 0, shippingSellerCost: null, shippingType: 'retiro', discountAmount: 10, discountSellerFunded: null });
        expect(costosDeIntercorp(pedido({ totals: [{ id: 'Shipping', value: 12 }] })).shippingType).toBe('comprador');
    });

    it('traduce el pedido: líneas por id de producto, cliente, envío y hora de Perú', () => {
        const o = normalizarPedidoIntercorp(pedido());
        expect(o.externalId).toBe('v100plzv-01');
        expect(o.paid).toBe(true);
        expect(o.saleState).toBe('pendiente');
        expect(o.totalAmount).toBe(130);
        expect(o.currency).toBe('PEN');
        expect(o.orderDate.toISOString()).toBe('2026-11-03T15:11:12.000Z');
        const l = o.normalized.lines[0];
        expect(l.sku).toBeNull();
        expect(l.channelItemId).toBe('1792012984810');
        expect(l.unitPrice).toBe(130);
        expect(l.trackingCode).toBe('TRK1');
        expect(o.normalized.customerName).toBe('Ana Pérez');
        expect(o.normalized.details.customer.document).toBe('12345678');
        expect(o.normalized.details.shipping.address.city).toBe('LA MOLINA');
        expect(o.normalized.details.notes).toBe('Vendido en Plaza Vea');
    });
});

describe('Intercorp: utilidades', () => {
    it('correo normalizado o vacío si no es correo', () => {
        expect(normalizarCorreoDeIntercorp('  Ventas@Tienda.PE ')).toBe('ventas@tienda.pe');
        expect(normalizarCorreoDeIntercorp('no-es-correo')).toBe('');
    });

    it('fecha de filtro en hora de Perú', () => {
        expect(fechaDeFiltroIntercorp(new Date('2026-12-05T03:00:00Z'))).toBe('2026-12-04');
        expect(fechaDeFiltroIntercorp(new Date('2026-12-05T06:00:00Z'))).toBe('2026-12-05');
    });
});

describe('Intercorp: enlaces públicos', () => {
    const { enlaceDeBusquedaPublica } = require('./intercorp-mapping');
    it('toma la ficha de la búsqueda pública solo si es de esa tienda y por https', () => {
        const r = [{ link: 'https://www.oechsle.pe/mini-parlante---negro-1002021784/p' }];
        expect(enlaceDeBusquedaPublica(r, 'www.oechsle.pe')).toBe('https://www.oechsle.pe/mini-parlante---negro-1002021784/p');
        expect(enlaceDeBusquedaPublica(r, 'www.promart.pe')).toBeNull();
        expect(enlaceDeBusquedaPublica([{ link: 'http://www.oechsle.pe/x/p' }], 'www.oechsle.pe')).toBeNull();
        expect(enlaceDeBusquedaPublica([], 'www.oechsle.pe')).toBeNull();
        expect(enlaceDeBusquedaPublica({ error: 1 }, 'www.oechsle.pe')).toBeNull();
    });

    it('cada fila trae la cuenta y las tiendas donde está aprobada', () => {
        const f = filasDeProductoIntercorp(producto({}, { marketplaceStatus: [{ accountName: 'plazavea', status: 'APPROVED' }, { accountName: 'promart', status: 'PENDING' }] })).filas[0];
        expect(f.cuenta).toBe('TIENDAPRUEBA');
        expect(f.tiendas).toEqual(['plazavea']);
        expect(f.productSku).toBe('1792012985144');
    });
});
