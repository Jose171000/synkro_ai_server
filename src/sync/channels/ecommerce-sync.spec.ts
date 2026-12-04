import { BadRequestException } from '@nestjs/common';
import { EcommerceSyncService } from './ecommerce-sync.service';
import { ChannelListingRow, ChannelOrder } from './channel-types';

/**
 * Lógica común de WooCommerce y Shopify. Lo que se protege: se enlaza por SKU
 * sin pisar el stock ni el precio de lo que ya existe, la revisión periódica
 * solo toca el espejo del canal, una venta descuenta el stock y avisa a los
 * demás canales una sola vez, y el historial no mueve el stock.
 */

// ── Repositorios en memoria ──
function coincide(entidad: any, donde: any): boolean {
    if (Array.isArray(donde)) return donde.some(d => coincide(entidad, d));
    return Object.entries(donde ?? {}).every(([k, v]: [string, any]) => {
        const actual = entidad?.[k];
        if (v && typeof v === 'object' && '_type' in v) return v._type === 'isNull' ? actual == null : true;
        if (v && typeof v === 'object' && !(v instanceof Date)) return actual != null && coincide(actual, v);
        return actual === v;
    });
}
function repoEnMemoria(tabla: any[], prefijo: string) {
    return {
        findOne: jest.fn(async ({ where }: any) => tabla.find(x => coincide(x, where)) ?? null),
        find: jest.fn(async ({ where }: any = {}) => tabla.filter(x => coincide(x, where ?? {}))),
        create: jest.fn((d: any) => ({ ...d })),
        save: jest.fn(async (e: any) => {
            if (!e.id) { e.id = `${prefijo}-${tabla.length + 1}`; tabla.push(e); }
            else if (!tabla.includes(e)) { const i = tabla.findIndex(x => x.id === e.id); if (i >= 0) tabla[i] = e; else tabla.push(e); }
            return e;
        }),
        update: jest.fn(async (id: string, datos: any) => { Object.assign(tabla.find(x => x.id === id) ?? {}, datos); }),
    };
}

const SCOPE = { userId: 'u1', storeId: 't1' };
const cuenta = (over: any = {}) => ({
    id: 'wc1', marketplace: 'woocommerce', externalUserId: 'mitienda.com', externalNickname: 'mitienda.com',
    accessToken: 'ck_1', status: 'active', currency: 'PEN', secrets: { siteUrl: 'https://mitienda.com', consumerSecret: 'cs_1' },
    owner: { id: 'u1' }, store: { id: 't1' }, ...over,
});
const fila = (over: Partial<ChannelListingRow> = {}): ChannelListingRow => ({
    sku: 'REL-01', externalId: '10', variationId: null, title: 'Reloj', variation: null, regularPrice: 90, salePrice: null,
    stock: 7, status: 'published', permalink: 'https://mitienda.com/reloj', imageUrl: 'https://img/a.jpg',
    images: ['https://img/a.jpg'], currency: 'PEN', ...over,
});
const venta = (over: Partial<ChannelOrder> = {}, lineas: any[] = [{ sku: 'REL-01', title: 'Reloj', quantity: 2, unitPrice: 45 }]): ChannelOrder => ({
    externalId: '501', paid: true, channelStatus: 'processing', totalAmount: 90, currency: 'PEN', orderDate: new Date('2026-10-09T12:00:00Z'),
    normalized: {
        orderNumber: '501', customerName: 'Ana Ruiz', shipByDate: null, lines: lineas,
        details: { customer: { name: 'Ana Ruiz', email: null, phone: null, document: null }, shipping: { method: null, status: null, trackingCode: null, carrier: null, shipBy: null, deliveryBy: null, address: { line: null, city: null, region: null, country: null, postalCode: null, receiver: null, notes: null } }, payment: { method: null, status: null, paidAmount: 90, installments: null, approvedAt: null }, notes: null, channelStatus: 'processing' },
    },
    ...over,
});

function construir(over: { conexiones?: any[]; productos?: any[]; enlaces?: any[]; variantImport?: any } = {}) {
    const conexiones = over.conexiones ?? [];
    const productos = over.productos ?? [];
    const enlaces = over.enlaces ?? [];
    const ventas: any[] = [];
    const avisos: any[] = [];
    const claves = new Set<string>();

    const cliente: any = {
        channel: 'woocommerce',
        verify: jest.fn().mockResolvedValue({ accountId: 'mitienda.com', nickname: 'mitienda.com', currency: 'PEN' }),
        listListings: jest.fn().mockResolvedValue({ rows: [], sinSku: 0, productos: 0, incompleto: false }),
        fotosDeProductos: jest.fn().mockResolvedValue(new Map()),
        setInventory: jest.fn().mockResolvedValue(undefined),
        listOrders: jest.fn().mockResolvedValue({ orders: [], incompleto: false }),
    };
    const sync: any = {
        registerChannel: jest.fn(),
        resolveConnection: jest.fn(async () => conexiones[0]),
        getValidConnectionById: jest.fn(async (id: string) => conexiones.find(c => c.id === id)),
        findOrCreateConnection: jest.fn(async (_s: any, marketplace: string, externalUserId: string) =>
            conexiones.find(c => c.marketplace === marketplace && c.externalUserId === externalUserId) ?? { marketplace, externalUserId, owner: { id: 'u1' }, store: { id: 't1' } }),
        saveConnection: jest.fn(async (_s: any, c: any) => { if (!c.id) { c.id = 'nueva'; conexiones.push(c); } return c; }),
        findProductBySku: jest.fn(async (_s: any, sku: string) => {
            const p = productos.find(x => x.sku === sku);
            if (!p) return { product: null, otraTienda: false };
            return p.store && p.store.id !== 't1' ? { product: null, otraTienda: true } : { product: p, otraTienda: false };
        }),
        propagateStock: jest.fn().mockResolvedValue(undefined),
        reponerStockDeVenta: jest.fn().mockResolvedValue(undefined),
    };
    const repoProductos = repoEnMemoria(productos, 'prod');
    const repoEnlaces = repoEnMemoria(enlaces, 'enl');
    const repoVentas = repoEnMemoria(ventas, 'venta');
    const redis: any = { set: jest.fn(async (k: string) => { if (claves.has(k)) return null; claves.add(k); return 'OK'; }), del: jest.fn(async (k: string) => { claves.delete(k); }) };
    const notificaciones: any = { notify: jest.fn(async (u: string, a: any) => { avisos.push({ u, ...a }); }) };

    const alertas: any = { notificar: jest.fn(async () => undefined) };
    const service = new EcommerceSyncService(
        sync, {} as any, repoEnlaces as any, repoVentas as any, repoProductos as any, redis, notificaciones, alertas,
        cliente, cliente, cliente, over.variantImport,
    );
    return { service, cliente, sync, productos, enlaces, ventas, avisos, conexiones, repoProductos };
}

describe('conectar una tienda', () => {
    it('guarda la clave y, en WooCommerce, el secret y la dirección cifrados en secrets', async () => {
        const { service, conexiones, cliente } = construir();
        const r = await service.connect(SCOPE, 'woocommerce', { site: 'mitienda.com', token: ' ck_1 ', secret: ' cs_1 ', label: 'Web' });

        expect(cliente.verify).toHaveBeenCalledWith({ site: 'mitienda.com', token: 'ck_1', secret: 'cs_1' });
        expect(r).toMatchObject({ id: 'nueva', marketplace: 'woocommerce', nickname: 'mitienda.com', currency: 'PEN' });
        expect(conexiones[0]).toMatchObject({
            externalUserId: 'mitienda.com', accessToken: 'ck_1', status: 'active', currency: 'PEN',
            secrets: { siteUrl: 'https://mitienda.com', consumerSecret: 'cs_1' },
        });
    });

    it('en Shopify no guarda secrets y el token va en accessToken', async () => {
        const { service, conexiones, cliente } = construir();
        cliente.verify.mockResolvedValue({ accountId: 'mitienda.myshopify.com', nickname: 'Mi Tienda', currency: 'USD' });
        await service.connect(SCOPE, 'shopify', { site: 'mitienda', token: 'shpat_1' });

        expect(conexiones[0]).toMatchObject({ externalUserId: 'mitienda.myshopify.com', accessToken: 'shpat_1', secrets: null, currency: 'USD' });
    });

    it('si las claves no sirven no se guarda nada', async () => {
        const { service, conexiones, cliente } = construir();
        cliente.verify.mockRejectedValue(new BadRequestException('WooCommerce rechazó las claves'));
        await expect(service.connect(SCOPE, 'woocommerce', { site: 'x.com', token: 'a', secret: 'b' })).rejects.toThrow(/rechazó/);
        expect(conexiones).toHaveLength(0);
    });

    it('pide el Consumer Secret en WooCommerce', async () => {
        const { service } = construir();
        await expect(service.connect(SCOPE, 'woocommerce', { site: 'x.com', token: 'a' })).rejects.toThrow(/Consumer Secret/);
    });

    it('las credenciales se reconstruyen al usar la cuenta', () => {
        const { service } = construir();
        expect(service.authOf(cuenta() as any)).toEqual({ site: 'https://mitienda.com', token: 'ck_1', secret: 'cs_1' });
        expect(service.authOf(cuenta({ marketplace: 'shopify', externalUserId: 'a.myshopify.com', accessToken: 'shpat', secrets: null }) as any))
            .toEqual({ site: 'a.myshopify.com', token: 'shpat' });
    });
});

describe('importar publicaciones por SKU', () => {
    it('crea el producto como borrador y lo enlaza con su publicación', async () => {
        const { service, cliente, productos, enlaces } = construir({ conexiones: [cuenta()] });
        cliente.listListings.mockResolvedValue({ rows: [fila()], sinSku: 0, productos: 1, incompleto: false });

        const r = await service.importListings(SCOPE, 'woocommerce', undefined);

        expect(r).toMatchObject({ total: 1, nuevas: 1, yaEnCatalogo: 0, enlazadas: 1 });
        expect(productos[0]).toMatchObject({ sku: 'REL-01', name: 'Reloj', price: 90, stock: 7, status: 'draft', store: { id: 't1' } });
        expect(enlaces[0]).toMatchObject({ marketplace: 'woocommerce', externalId: '10', variationId: null, syncStatus: 'published', lastStockSynced: 7, connection: { id: 'wc1' } });
    });

    it('enlaza un producto existente SIN tocar su stock ni su precio', async () => {
        const existente = { id: 'p1', sku: 'REL-01', name: 'Mío', stock: 20, price: 100, store: { id: 't1' } };
        const { service, cliente, productos, enlaces, repoProductos } = construir({ conexiones: [cuenta()], productos: [existente] });
        cliente.listListings.mockResolvedValue({ rows: [fila()], sinSku: 0, productos: 1, incompleto: false });

        const r = await service.importListings(SCOPE, 'woocommerce', undefined);

        expect(r).toMatchObject({ yaEnCatalogo: 1, nuevas: 0, enlazadas: 1 });
        expect(productos[0]).toMatchObject({ stock: 20, price: 100, name: 'Mío' });
        expect(repoProductos.save).not.toHaveBeenCalled();
        expect(enlaces[0].product).toEqual({ id: 'p1' });
        expect(enlaces[0].lastStockSynced).toBe(7); // lo del canal, para que el desfase se vea
    });

    it('cada variante es su propio producto enlazado a la misma publicación', async () => {
        const { service, cliente, productos, enlaces } = construir({ conexiones: [cuenta()] });
        cliente.listListings.mockResolvedValue({
            rows: [
                fila({ sku: 'POLO-S', externalId: '20', variationId: '201', variation: 'Talla: S', title: 'Polo', stock: 4 }),
                fila({ sku: 'POLO-M', externalId: '20', variationId: '202', variation: 'Talla: M', title: 'Polo', stock: 5 }),
            ],
            sinSku: 1, productos: 1, incompleto: false,
        });

        const r = await service.importListings(SCOPE, 'woocommerce', undefined);

        expect(r).toMatchObject({ publicaciones: 1, total: 2, nuevas: 2, sinSku: 1 });
        expect(productos.map(p => [p.sku, p.name])).toEqual([['POLO-S', 'Polo - Talla: S'], ['POLO-M', 'Polo - Talla: M']]);
        expect(enlaces.map(e => [e.externalId, e.variationId])).toEqual([['20', '201'], ['20', '202']]);
    });

    it('la vista previa no escribe nada', async () => {
        const { service, cliente, productos, enlaces, avisos } = construir({ conexiones: [cuenta()] });
        cliente.listListings.mockResolvedValue({ rows: [fila()], sinSku: 0, productos: 1, incompleto: false });

        const r = await service.importListings(SCOPE, 'woocommerce', undefined, { dryRun: true });

        expect(r).toMatchObject({ total: 1, nuevas: 1, enlazadas: 0 });
        expect(productos).toHaveLength(0);
        expect(enlaces).toHaveLength(0);
        expect(avisos).toHaveLength(0);
    });

    it('un SKU de OTRA tienda del dueño no se importa ni se pisa', async () => {
        const ajeno = { id: 'p9', sku: 'REL-01', stock: 3, store: { id: 't2' } };
        const { service, cliente, enlaces } = construir({ conexiones: [cuenta()], productos: [ajeno] });
        cliente.listListings.mockResolvedValue({ rows: [fila()], sinSku: 0, productos: 1, incompleto: false });

        const r = await service.importListings(SCOPE, 'woocommerce', undefined);

        expect(r).toMatchObject({ enOtraTienda: 1, enlazadas: 0 });
        expect(enlaces).toHaveLength(0);
    });
});

describe('mantener las publicaciones al día', () => {
    const producto = { id: 'p1', sku: 'REL-01', stock: 20, price: 100 };
    const enlace = (over: any = {}) => ({
        id: 'e1', marketplace: 'woocommerce', externalId: '10', variationId: null, syncStatus: 'published',
        lastStockSynced: 20, product: producto, connection: { id: 'wc1' }, ...over,
    });

    it('actualiza estado, precio y stock del canal sin tocar el producto', async () => {
        const { service, cliente, enlaces } = construir({ conexiones: [cuenta()], productos: [producto], enlaces: [enlace()] });
        cliente.listListings.mockResolvedValue({ rows: [fila({ status: 'paused', stock: 3, regularPrice: 80 })], sinSku: 0, productos: 1, incompleto: false });

        const r = await service.refresh(cuenta() as any);

        expect(r).toEqual({ revisadas: 1, actualizadas: 1, ausentes: 0 });
        expect(enlaces[0]).toMatchObject({ syncStatus: 'paused', lastStockSynced: 3, regularPrice: 80 });
        expect(producto).toMatchObject({ stock: 20, price: 100 });
    });

    it('encuentra el enlace por SKU si el canal cambió el id de la publicación', async () => {
        const { service, cliente, enlaces } = construir({ conexiones: [cuenta()], productos: [producto], enlaces: [enlace({ externalId: 'viejo' })] });
        cliente.listListings.mockResolvedValue({ rows: [fila({ externalId: '99' })], sinSku: 0, productos: 1, incompleto: false });

        await service.refresh(cuenta() as any);

        expect(enlaces[0].externalId).toBe('99');
    });

    it('un producto que desapareció se pausa, pero solo si la lectura fue completa', async () => {
        const completa = construir({ conexiones: [cuenta()], productos: [producto], enlaces: [enlace()] });
        await completa.service.refresh(cuenta() as any);
        expect(completa.enlaces[0]).toMatchObject({ syncStatus: 'paused', lastError: expect.stringMatching(/ya no existe en WooCommerce/) });

        const cortada = construir({ conexiones: [cuenta()], productos: [producto], enlaces: [enlace()] });
        cortada.cliente.listListings.mockResolvedValue({ rows: [], sinSku: 0, productos: 0, incompleto: true });
        await cortada.service.refresh(cuenta() as any);
        expect(cortada.enlaces[0].syncStatus).toBe('published');
    });

    it('sin enlaces no lee el catálogo', async () => {
        const { service, cliente } = construir({ conexiones: [cuenta()] });
        expect(await service.refresh(cuenta() as any)).toEqual({ revisadas: 0, actualizadas: 0, ausentes: 0 });
        expect(cliente.listListings).not.toHaveBeenCalled();
    });
});

describe('stock hacia el canal', () => {
    it('manda el stock y el precio actuales a la publicación o variante enlazada', async () => {
        const producto = { id: 'p1', sku: 'POLO-M', stock: 6, price: 45 };
        const { service, cliente, enlaces } = construir({
            conexiones: [cuenta()], productos: [producto],
            enlaces: [{ id: 'e1', marketplace: 'woocommerce', externalId: '20', variationId: '202', syncStatus: 'published', product: producto, connection: { id: 'wc1' } }],
        });

        await service.pushInventory('woocommerce', 'p1', 'wc1');

        expect(cliente.setInventory).toHaveBeenCalledWith(
            { site: 'https://mitienda.com', token: 'ck_1', secret: 'cs_1' },
            { externalId: '20', variationId: '202' },
            { stock: 6, price: 45 },
        );
        expect(enlaces[0]).toMatchObject({ lastStockSynced: 6, lastError: null });
    });

    it('si el canal rechaza el envío, el motivo queda en el enlace y el error sube', async () => {
        const producto = { id: 'p1', sku: 'A', stock: 6, price: 45 };
        const { service, cliente, enlaces } = construir({
            conexiones: [cuenta()], productos: [producto],
            enlaces: [{ id: 'e1', marketplace: 'woocommerce', externalId: '20', variationId: null, syncStatus: 'published', product: producto, connection: { id: 'wc1' } }],
        });
        cliente.setInventory.mockRejectedValue(new Error('WooCommerce rechazó las claves'));

        await expect(service.pushInventory('woocommerce', 'p1', 'wc1')).rejects.toThrow(/rechazó/);
        expect(enlaces[0].lastError).toMatch(/rechazó las claves/);
    });

    it('quitar el descuento general retira la oferta de la tienda aunque la última lectura todavía la muestre', async () => {
        const producto = { id: 'p1', sku: 'A', stock: 6, price: 350, salePrice: null };
        // La tienda mostraba 165 (lo leyó la última revisión) y Synkro lo había puesto (lastPromoSynced).
        const { service, cliente, enlaces } = construir({
            conexiones: [cuenta()], productos: [producto],
            enlaces: [{ id: 'e1', marketplace: 'woocommerce', externalId: '20', variationId: '202', syncStatus: 'published', product: producto, connection: { id: 'wc1' }, salePrice: 165, lastPromoSynced: '165|2026-11-14|2026-11-24' }],
        });
        await service.pushInventory('woocommerce', 'p1', 'wc1');
        expect(cliente.setInventory).toHaveBeenCalledWith(expect.anything(), { externalId: '20', variationId: '202' }, expect.objectContaining({ descuento: { precio: null } }));
        expect(enlaces[0]).toMatchObject({ lastPromoSynced: null, salePrice: null });
    });

    it('una oferta que la tienda tiene por su cuenta (Synkro no la puso) no se toca', async () => {
        const producto = { id: 'p1', sku: 'A', stock: 6, price: 350, salePrice: null };
        const { service, cliente } = construir({
            conexiones: [cuenta()], productos: [producto],
            enlaces: [{ id: 'e1', marketplace: 'woocommerce', externalId: '20', variationId: null, syncStatus: 'published', product: producto, connection: { id: 'wc1' }, salePrice: 300, lastPromoSynced: null }],
        });
        await service.pushInventory('woocommerce', 'p1', 'wc1');
        expect(cliente.setInventory.mock.calls[0][2]).not.toHaveProperty('descuento');
    });

    it('un descuento general vigente se manda con sus fechas y queda anotado en el enlace', async () => {
        const producto = { id: 'p1', sku: 'A', stock: 6, price: 350, salePrice: 165, saleStartDate: '2026-11-14', saleEndDate: '2026-11-24' };
        const { service, cliente, enlaces } = construir({
            conexiones: [cuenta()], productos: [producto],
            enlaces: [{ id: 'e1', marketplace: 'woocommerce', externalId: '20', variationId: null, syncStatus: 'published', product: producto, connection: { id: 'wc1' }, salePrice: null, lastPromoSynced: null }],
        });
        await service.pushInventory('woocommerce', 'p1', 'wc1');
        expect(cliente.setInventory.mock.calls[0][2]).toMatchObject({ descuento: { precio: 165, desde: '2026-11-14', hasta: '2026-11-24' } });
        expect(enlaces[0]).toMatchObject({ salePrice: 165, lastPromoSynced: '165|2026-11-14|2026-11-24' });
    });

    it('un enlace pausado no recibe stock', async () => {
        const producto = { id: 'p1', sku: 'A', stock: 6, price: 45 };
        const { service, cliente } = construir({
            conexiones: [cuenta()], productos: [producto],
            enlaces: [{ id: 'e1', marketplace: 'woocommerce', externalId: '20', syncStatus: 'paused', product: producto, connection: { id: 'wc1' } }],
        });
        await service.pushInventory('woocommerce', 'p1', 'wc1');
        expect(cliente.setInventory).not.toHaveBeenCalled();
    });
});

describe('ventas', () => {
    it('una venta pagada descuenta el stock y lo propaga a los demás canales, sin devolverlo al de la venta', async () => {
        const producto = { id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } };
        const { service, ventas, avisos, sync } = construir({ conexiones: [cuenta()], productos: [producto] });

        const nueva = await service.aplicarVenta(cuenta() as any, venta(), { soloRegistro: false });

        expect(nueva).toBe(true);
        expect(producto.stock).toBe(18);
        expect(sync.propagateStock).toHaveBeenCalledWith('u1', 'p1', 'wc1');
        // El id de la venta lleva la tienda: dos tiendas WooCommerce pueden repetir el número.
        expect(ventas[0]).toMatchObject({ marketplace: 'woocommerce', externalId: 'mitienda.com:501', customerName: 'Ana Ruiz', store: { id: 't1' }, connection: { id: 'wc1' }, itemsCount: 2 });
        expect(ventas[0].items[0]).toMatchObject({ sku: 'REL-01', stockBefore: 20, stockAfter: 18 });
        expect(avisos.map(a => a.type)).toContain('sale');
    });

    it('una venta de ANTES de conectar la cuenta queda como constancia: ni stock, ni correo, ni aviso', async () => {
        const producto = { id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } };
        // La cuenta se conectó el 20 de octubre; la venta (por defecto del 9 de octubre) es anterior.
        const conectada = cuenta({ createdAt: new Date('2026-10-20T12:00:00Z') });
        const { service, ventas, avisos, sync } = construir({ conexiones: [conectada], productos: [producto] });
        const alertas = (service as any).saleAlerts;

        const registrada = await service.aplicarVenta(conectada as any, venta(), { soloRegistro: false });

        expect(registrada).toBe(true);
        expect(ventas).toHaveLength(1);
        expect(producto.stock).toBe(20);
        expect(sync.propagateStock).not.toHaveBeenCalled();
        expect(alertas.notificar).not.toHaveBeenCalled();
        expect(avisos).toHaveLength(0);
    });

    it('una venta de DESPUÉS de conectar sí descuenta el stock y avisa por correo', async () => {
        const producto = { id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } };
        const conectada = cuenta({ createdAt: new Date('2026-10-01T12:00:00Z') });
        const { service, avisos } = construir({ conexiones: [conectada], productos: [producto] });
        const alertas = (service as any).saleAlerts;

        await service.aplicarVenta(conectada as any, venta(), { soloRegistro: false });

        expect(producto.stock).toBe(18);
        expect(alertas.notificar).toHaveBeenCalledTimes(1);
        expect(avisos.map(a => a.type)).toContain('sale');
    });

    it('la misma venta no se aplica dos veces', async () => {
        const producto = { id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } };
        const { service, ventas } = construir({ conexiones: [cuenta()], productos: [producto] });

        await service.aplicarVenta(cuenta() as any, venta(), { soloRegistro: false });
        const segunda = await service.aplicarVenta(cuenta() as any, venta(), { soloRegistro: false });

        expect(segunda).toBe(false);
        expect(producto.stock).toBe(18);
        expect(ventas).toHaveLength(1);
    });

    it('una venta sin pagar o cancelada no se registra ni mueve el stock', async () => {
        const producto = { id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } };
        const { service, ventas, sync } = construir({ conexiones: [cuenta()], productos: [producto] });

        expect(await service.aplicarVenta(cuenta() as any, venta({ paid: false, channelStatus: 'pending' }), { soloRegistro: false })).toBe(false);
        expect(producto.stock).toBe(20);
        expect(ventas).toHaveLength(0);
        expect(sync.propagateStock).not.toHaveBeenCalled();
    });

    it('si se paga más tarde, la siguiente consulta sí la registra', async () => {
        const producto = { id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } };
        const { service } = construir({ conexiones: [cuenta()], productos: [producto] });

        await service.aplicarVenta(cuenta() as any, venta({ paid: false }), { soloRegistro: false });
        expect(await service.aplicarVenta(cuenta() as any, venta(), { soloRegistro: false })).toBe(true);
        expect(producto.stock).toBe(18);
    });

    it('un SKU que no está en el catálogo registra la venta pero no descuenta nada', async () => {
        const { service, ventas, sync } = construir({ conexiones: [cuenta()] });
        const nueva = await service.aplicarVenta(cuenta() as any, venta(), { soloRegistro: false });

        expect(nueva).toBe(true);
        expect(ventas).toHaveLength(1);
        expect(sync.propagateStock).not.toHaveBeenCalled();
    });

    it('avisa cuando el stock queda en cero', async () => {
        const producto = { id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 2, store: { id: 't1' } };
        const { service, avisos } = construir({ conexiones: [cuenta()], productos: [producto] });
        await service.aplicarVenta(cuenta() as any, venta(), { soloRegistro: false });
        expect(avisos.some(a => a.type === 'low-stock' && a.severity === 'error')).toBe(true);
    });

    it('el historial deja la constancia sin tocar el stock ni avisar', async () => {
        const producto = { id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } };
        const { service, cliente, ventas, avisos, sync } = construir({ conexiones: [cuenta()], productos: [producto] });
        cliente.listOrders.mockResolvedValue({ orders: [venta(), venta({ externalId: '502' })], incompleto: false });

        const r = await service.history(cuenta() as any, new Date('2026-07-01'), new Date('2026-10-08'));

        expect(r).toEqual({ registradas: 2, yaRegistradas: 0, incompleto: false });
        expect(ventas).toHaveLength(2);
        expect(producto.stock).toBe(20);
        expect(avisos).toHaveLength(0);
        expect(sync.propagateStock).not.toHaveBeenCalled();
        expect(cliente.listOrders.mock.calls[0][1]).toMatchObject({ createdFrom: new Date('2026-07-01'), createdTo: new Date('2026-10-08') });
    });

    it('importar el historial dos veces no duplica nada', async () => {
        const { service, cliente, ventas } = construir({ conexiones: [cuenta()] });
        cliente.listOrders.mockResolvedValue({ orders: [venta()], incompleto: false });
        await service.history(cuenta() as any, new Date('2026-07-01'), new Date('2026-10-08'));
        const segunda = await service.history(cuenta() as any, new Date('2026-07-01'), new Date('2026-10-08'));
        expect(segunda).toEqual({ registradas: 0, yaRegistradas: 1, incompleto: false });
        expect(ventas).toHaveLength(1);
    });

    it('la consulta periódica pide lo modificado en las últimas 48 horas', async () => {
        const { service, cliente } = construir({ conexiones: [cuenta()] });
        await service.poll(cuenta() as any);
        const { updatedFrom } = cliente.listOrders.mock.calls[0][1];
        const horas = (Date.now() - updatedFrom.getTime()) / 3_600_000;
        expect(horas).toBeGreaterThan(47.9);
        expect(horas).toBeLessThan(48.1);
    });

    it('si no se pudo guardar la venta por un error pasajero, se reintenta en la próxima consulta', async () => {
        const { service, cliente, repoProductos } = construir({ conexiones: [cuenta()] });
        const ventasRepo: any = (service as any).orders;
        ventasRepo.save.mockRejectedValueOnce(Object.assign(new Error('conexión caída'), { code: '08006' }));
        cliente.listOrders.mockResolvedValue({ orders: [venta()], incompleto: false });

        const primera = await service.poll(cuenta() as any);
        expect(primera.nuevos).toBe(0);
        const segunda = await service.poll(cuenta() as any);
        expect(segunda.nuevos).toBe(1);
        expect(repoProductos).toBeDefined();
    });
});

describe('WooCommerce: pedidos sin pago confirmado', () => {
    const sinPagar = (over: Partial<ChannelOrder> = {}) =>
        venta({ paid: false, channelStatus: 'pending', saleState: 'sin_pagar', registrarSinPago: true, ...over });
    const preparar = () => {
        const productos = [{ id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 10, store: { id: 't1' }, owner: { id: 'u1' } }];
        return { ...construir({ productos, conexiones: [cuenta()] }), productos };
    };

    it('se ven en Ventas, sin descontar stock ni avisar, y no se duplican', async () => {
        const { service, ventas, avisos, productos } = preparar();
        expect(await service.aplicarVenta(cuenta() as any, sinPagar(), { soloRegistro: false })).toBe(true);
        expect(await service.aplicarVenta(cuenta() as any, sinPagar(), { soloRegistro: false })).toBe(false);
        expect(ventas).toHaveLength(1);
        expect(ventas[0].saleState).toBe('sin_pagar');
        expect(productos[0].stock).toBe(10);
        expect(avisos).toHaveLength(0);

        await service.aplicarVenta(cuenta() as any, sinPagar({ channelStatus: 'cancelled', saleState: 'cancelado' }), { soloRegistro: false });
        expect(ventas[0].saleState).toBe('cancelado');
        expect(productos[0].stock).toBe(10);
    });

    it('al confirmarse el pago pasan a venta: descuentan stock y avisan una sola vez', async () => {
        const { service, ventas, avisos, productos } = preparar();
        await service.aplicarVenta(cuenta() as any, sinPagar(), { soloRegistro: false });
        const pagada = venta({ saleState: 'pendiente', registrarSinPago: true });

        // El historial no mueve stock: la deja para la consulta periódica.
        expect(await service.aplicarVenta(cuenta() as any, pagada, { soloRegistro: true })).toBe(false);
        expect(await service.aplicarVenta(cuenta() as any, pagada, { soloRegistro: false })).toBe(true);
        await service.aplicarVenta(cuenta() as any, pagada, { soloRegistro: false });

        expect(ventas).toHaveLength(1);
        expect(ventas[0].saleState).toBe('pendiente');
        expect(ventas[0].details.noAplicada).toBeUndefined();
        expect(productos[0].stock).toBe(8);
        expect(avisos.length).toBeGreaterThan(0);
    });

    it('una venta ya pagada no vuelve a «sin pagar» porque la tienda la ponga en espera', async () => {
        const { service, ventas, productos } = preparar();
        await service.aplicarVenta(cuenta() as any, venta({ saleState: 'pendiente', registrarSinPago: true }), { soloRegistro: false });
        await service.aplicarVenta(cuenta() as any, sinPagar({ channelStatus: 'on-hold' }), { soloRegistro: false });
        expect(ventas[0].saleState).toBe('pendiente');
        expect(productos[0].stock).toBe(8);
    });
});

describe('registro en SyncService', () => {
    it('se da de alta para los tres canales al arrancar', () => {
        const { service, sync } = construir();
        service.onModuleInit();
        expect(sync.registerChannel).toHaveBeenCalledTimes(3);
        expect(sync.registerChannel.mock.calls.map((c: any[]) => c[0])).toEqual(['woocommerce', 'shopify', 'ripley']);
    });
});

// ── Ripley (Mirakl): la clave va en la cabecera, el estado del pedido se refleja y por ahora solo se lee ──

const cuentaRipley = (over: any = {}) => ({
    id: 'rp1', marketplace: 'ripley', externalUserId: '2001', externalNickname: 'Mi Tienda Ripley',
    accessToken: 'clave-de-prueba-1234567890', status: 'active', currency: 'PEN', secrets: { site: 'ripleyperu-prod.mirakl.net' },
    owner: { id: 'u1' }, store: { id: 't1' }, ...over,
});
const ventaRipley = (estado: string, saleState: any, extra: Partial<ChannelOrder> = {}, envio: any = {}): ChannelOrder => {
    const base = venta({ externalId: '22032706-A', channelStatus: estado, saleState, paid: !['canceled', 'refused'].includes(estado) }, [{ sku: 'REL-01', title: 'Reloj', quantity: 2, unitPrice: 45 }]);
    base.normalized.orderNumber = '22032706-A';
    base.normalized.details.channelStatus = estado;
    base.normalized.details.shipping = { ...base.normalized.details.shipping, status: estado, ...envio };
    base.costs = { shippingPaid: 5, shippingSellerCost: null, shippingType: 'comprador', discountAmount: 2, discountSellerFunded: null };
    base.normalized.costs = base.costs;
    return Object.assign(base, extra);
};

describe('Ripley: conectar', () => {
    it('sin dirección usa la de Perú, valida la clave contra la API y guarda la dirección en secrets', async () => {
        const { service, conexiones, cliente } = construir();
        cliente.verify.mockResolvedValue({ accountId: '2001', nickname: 'Mi Tienda Ripley', currency: 'PEN' });
        const r = await service.connect(SCOPE, 'ripley', { site: '', token: ' clave-de-prueba-1234567890 ', label: 'Principal' });

        expect(cliente.verify).toHaveBeenCalledWith({ site: 'ripleyperu-prod.mirakl.net', token: 'clave-de-prueba-1234567890', secret: undefined });
        expect(r).toMatchObject({ marketplace: 'ripley', nickname: 'Mi Tienda Ripley', currency: 'PEN' });
        expect(conexiones[0]).toMatchObject({ externalUserId: '2001', accessToken: 'clave-de-prueba-1234567890', secrets: { site: 'ripleyperu-prod.mirakl.net' }, status: 'active' });
    });

    it('una dirección que no es de Mirakl se rechaza ANTES de llamar a nadie (la clave no sale hacia otro sitio)', async () => {
        const { service, conexiones, cliente } = construir();
        await expect(service.connect(SCOPE, 'ripley', { site: 'https://malo.example.com', token: 'clave-de-prueba-1234567890' })).rejects.toThrow(/mirakl\.net/);
        await expect(service.connect(SCOPE, 'ripley', { site: 'ripleyperu-prod.mirakl.net.malo.com', token: 'clave-de-prueba-1234567890' })).rejects.toThrow(/mirakl\.net/);
        expect(cliente.verify).not.toHaveBeenCalled();
        expect(conexiones).toHaveLength(0);
    });

    it('una clave vacía o con espacios en medio se rechaza', async () => {
        const { service, cliente } = construir();
        await expect(service.connect(SCOPE, 'ripley', { site: '', token: '   ' })).rejects.toThrow(/Falta la clave/);
        await expect(service.connect(SCOPE, 'ripley', { site: '', token: 'clave con espacios 1234567890' })).rejects.toThrow(/no parece válida/);
        expect(cliente.verify).not.toHaveBeenCalled();
    });

    it('las credenciales se reconstruyen con la dirección guardada (o la de Perú si faltara)', () => {
        const { service } = construir();
        expect(service.authOf(cuentaRipley() as any)).toEqual({ site: 'ripleyperu-prod.mirakl.net', token: 'clave-de-prueba-1234567890' });
        expect(service.authOf(cuentaRipley({ secrets: null }) as any).site).toBe('ripleyperu-prod.mirakl.net');
    });
});

describe('Ripley: ventas y estados', () => {
    it('una venta nueva (esperando tu aceptación) se registra con su estado y su envío, descuenta stock y avisa', async () => {
        const producto = { id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } };
        const { service, ventas, avisos } = construir({ conexiones: [cuentaRipley()], productos: [producto] });

        const nueva = await service.aplicarVenta(cuentaRipley() as any, ventaRipley('waiting_acceptance', 'pendiente'), { soloRegistro: false });

        expect(nueva).toBe(true);
        expect(producto.stock).toBe(18);
        expect(ventas[0]).toMatchObject({
            marketplace: 'ripley', externalId: '2001:22032706-A', status: 'waiting_acceptance', saleState: 'pendiente',
            shippingPaid: 5, shippingType: 'comprador', discountAmount: 2,
        });
        expect(avisos.map((a) => a.type)).toContain('sale');
    });

    it('cuando aceptas y despachas en el portal, la app solo cambia el estado: no duplica la venta ni toca el stock', async () => {
        const producto = { id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } };
        const { service, ventas, sync } = construir({ conexiones: [cuentaRipley()], productos: [producto] });
        await service.aplicarVenta(cuentaRipley() as any, ventaRipley('waiting_acceptance', 'pendiente'), { soloRegistro: false });
        sync.propagateStock.mockClear();

        const otraVez = await service.aplicarVenta(
            cuentaRipley() as any,
            ventaRipley('shipped', 'enviado', {}, { trackingCode: 'TRK-99', carrier: 'Chilexpress' }),
            { soloRegistro: false },
        );

        expect(otraVez).toBe(false);
        expect(ventas).toHaveLength(1);
        expect(producto.stock).toBe(18);
        expect(sync.propagateStock).not.toHaveBeenCalled();
        expect(ventas[0]).toMatchObject({ status: 'shipped', saleState: 'enviado' });
        expect(ventas[0].details.shipping).toMatchObject({ status: 'shipped', trackingCode: 'TRK-99', carrier: 'Chilexpress' });
        expect(ventas[0].details.channelStatus).toBe('shipped');
    });

    it('recibida y cancelada también se reflejan, aunque una cancelada ya no «cuente» como venta nueva', async () => {
        const { service, ventas } = construir({ conexiones: [cuentaRipley()], productos: [{ id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } }] });
        await service.aplicarVenta(cuentaRipley() as any, ventaRipley('waiting_acceptance', 'pendiente'), { soloRegistro: false });
        await service.aplicarVenta(cuentaRipley() as any, ventaRipley('received', 'entregado'), { soloRegistro: false });
        expect(ventas[0]).toMatchObject({ status: 'received', saleState: 'entregado' });
        await service.aplicarVenta(cuentaRipley() as any, ventaRipley('canceled', 'cancelado'), { soloRegistro: false });
        expect(ventas[0]).toMatchObject({ status: 'canceled', saleState: 'cancelado' });
    });

    it('al pasar a cancelada o devuelta avisa de ello para reponer el stock, con el estado que tenía antes', async () => {
        const { service, ventas, sync } = construir({ conexiones: [cuentaRipley()], productos: [{ id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } }] });
        await service.aplicarVenta(cuentaRipley() as any, ventaRipley('waiting_acceptance', 'pendiente'), { soloRegistro: false });
        await service.aplicarVenta(cuentaRipley() as any, ventaRipley('shipped', 'enviado'), { soloRegistro: false });
        await service.aplicarVenta(cuentaRipley() as any, ventaRipley('closed', 'devuelto'), { soloRegistro: false });

        expect(sync.reponerStockDeVenta).toHaveBeenLastCalledWith(ventas[0].id, 'enviado', 'devuelto');
    });

    it('una venta cancelada o rechazada que nunca registramos no se crea', async () => {
        const { service, ventas } = construir({ conexiones: [cuentaRipley()] });
        expect(await service.aplicarVenta(cuentaRipley() as any, ventaRipley('refused', 'cancelado'), { soloRegistro: false })).toBe(false);
        expect(ventas).toHaveLength(0);
    });

    it('si nada cambió en Ripley, la consulta periódica no escribe en la base', async () => {
        const { service, ventas } = construir({ conexiones: [cuentaRipley()], productos: [{ id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } }] });
        await service.aplicarVenta(cuentaRipley() as any, ventaRipley('shipping', 'pendiente'), { soloRegistro: false });
        const antes = JSON.stringify(ventas[0]);
        await service.aplicarVenta(cuentaRipley() as any, ventaRipley('shipping', 'pendiente'), { soloRegistro: false });
        expect(JSON.stringify(ventas[0])).toBe(antes);
    });

    it('el historial registra la venta sin tocar el stock ni avisar', async () => {
        const producto = { id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } };
        const { service, ventas, avisos } = construir({ conexiones: [cuentaRipley()], productos: [producto] });
        await service.aplicarVenta(cuentaRipley() as any, ventaRipley('closed', 'entregado'), { soloRegistro: true });
        expect(ventas).toHaveLength(1);
        expect(producto.stock).toBe(20);
        expect(avisos).toHaveLength(0);
    });

    it('los otros canales siguen igual: una venta de WooCommerce ya registrada no cambia de estado', async () => {
        const { service, ventas } = construir({ conexiones: [cuenta()], productos: [{ id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 20, store: { id: 't1' } }] });
        await service.aplicarVenta(cuenta() as any, venta(), { soloRegistro: false });
        await service.aplicarVenta(cuenta() as any, venta({ channelStatus: 'completed' }), { soloRegistro: false });
        expect(ventas[0].status).toBe('processing');
        expect(ventas[0].saleState).toBeUndefined();
    });
});

describe('Ripley: por ahora solo se lee', () => {
    const handlerDe = (sync: any, canal: string) => sync.registerChannel.mock.calls.find((c: any[]) => c[0] === canal)[1];

    it('un cambio de stock de un producto enlazado a Ripley NO se manda a Ripley', async () => {
        const producto = { id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 5, price: 30 };
        const enlace = { id: 'e1', marketplace: 'ripley', product: producto, connection: { id: 'rp1' }, syncStatus: 'published', externalId: '77', variationId: null };
        const { service, sync, cliente } = construir({ conexiones: [cuentaRipley()], productos: [producto], enlaces: [enlace] });
        service.onModuleInit();

        const r = await handlerDe(sync, 'ripley').pushInventory('p1', 'rp1');

        expect(cliente.setInventory).not.toHaveBeenCalled();
        // Y se avisa que se omitió, para que el historial no diga «Enviado».
        expect(r).toEqual({ omitido: expect.stringContaining('apagado') });
    });

    describe('con el envío encendido (RIPLEY_PUSH_ENABLED)', () => {
        const antes = { ...process.env };
        afterEach(() => { process.env = { ...antes }; });
        const armar = () => {
            const producto = { id: 'p1', sku: '23090102', name: 'Bolso', stock: 4, price: 30 };
            const enlace = { id: 'e1', marketplace: 'ripley', product: producto, connection: { id: 'rp1' }, syncStatus: 'published', externalId: '777', variationId: null };
            return construir({ conexiones: [cuentaRipley()], productos: [producto], enlaces: [enlace] });
        };

        it('sin RIPLEY_PUSH_SKUS no sale nada aunque esté encendido', async () => {
            process.env.RIPLEY_PUSH_ENABLED = 'true';
            delete process.env.RIPLEY_PUSH_SKUS;
            const { service, sync, cliente } = armar();
            service.onModuleInit();
            const r = await handlerDe(sync, 'ripley').pushInventory('p1', 'rp1');
            expect(cliente.setInventory).not.toHaveBeenCalled();
            expect(r).toEqual({ omitido: expect.stringContaining('piloto') });
        });

        it('un SKU fuera de la lista del piloto no sale', async () => {
            process.env.RIPLEY_PUSH_ENABLED = 'true';
            process.env.RIPLEY_PUSH_SKUS = 'OTRO-SKU';
            const { service, sync, cliente } = armar();
            service.onModuleInit();
            await handlerDe(sync, 'ripley').pushInventory('p1', 'rp1');
            expect(cliente.setInventory).not.toHaveBeenCalled();
        });

        it('el SKU del piloto sale con su SKU y solo el stock (el precio queda como está en Ripley)', async () => {
            process.env.RIPLEY_PUSH_ENABLED = 'true';
            process.env.RIPLEY_PUSH_SKUS = '23090102';
            delete process.env.RIPLEY_PUSH_PRICE;
            const { service, sync, cliente, enlaces } = armar();
            service.onModuleInit();
            await handlerDe(sync, 'ripley').pushInventory('p1', 'rp1');
            expect(cliente.setInventory).toHaveBeenCalledWith(expect.anything(), { externalId: '777', variationId: null, sku: '23090102' }, { stock: 4, price: null });
            expect(enlaces[0].lastStockSynced).toBe(4);
            expect(enlaces[0].lastPriceSynced).toBeUndefined();
        });

        it('un cambio de precio manda SOLO el precio (el stock de Ripley se conserva) cuando RIPLEY_PUSH_PRICE=true', async () => {
            process.env.RIPLEY_PUSH_ENABLED = 'true';
            process.env.RIPLEY_PUSH_SKUS = '23090102';
            process.env.RIPLEY_PUSH_PRICE = 'true';
            const { service, sync, cliente, enlaces } = armar();
            service.onModuleInit();
            await handlerDe(sync, 'ripley').pushInventory('p1', 'rp1', { conPrecio: true, conStock: false });
            expect(cliente.setInventory).toHaveBeenCalledWith(expect.anything(), expect.anything(), { stock: null, price: 30 });
            expect(enlaces[0]).toMatchObject({ lastPriceSynced: 30, regularPrice: 30 });
            expect(enlaces[0].lastStockSynced).toBeUndefined();
        });

        it('un cambio de precio con RIPLEY_PUSH_PRICE apagado queda «omitido», no enviado', async () => {
            process.env.RIPLEY_PUSH_ENABLED = 'true';
            process.env.RIPLEY_PUSH_SKUS = '*';
            delete process.env.RIPLEY_PUSH_PRICE;
            const { service, sync, cliente } = armar();
            service.onModuleInit();
            const r = await handlerDe(sync, 'ripley').pushInventory('p1', 'rp1', { conPrecio: true, conStock: false });
            expect(cliente.setInventory).not.toHaveBeenCalled();
            expect(r).toEqual({ omitido: expect.stringContaining('precios') });
        });

        it('un cambio de stock nunca lleva el precio, aunque RIPLEY_PUSH_PRICE esté encendido', async () => {
            process.env.RIPLEY_PUSH_ENABLED = 'true';
            process.env.RIPLEY_PUSH_SKUS = '*';
            process.env.RIPLEY_PUSH_PRICE = 'true';
            const { service, sync, cliente } = armar();
            service.onModuleInit();
            await handlerDe(sync, 'ripley').pushInventory('p1', 'rp1', { conPrecio: false, conStock: true });
            expect(cliente.setInventory).toHaveBeenCalledWith(expect.anything(), expect.anything(), { stock: 4, price: null });
        });

        it('un descuento manda SOLO el descuento (ni stock ni precio de lista) y lo anota en la cuenta', async () => {
            process.env.RIPLEY_PUSH_ENABLED = 'true';
            process.env.RIPLEY_PUSH_SKUS = '*';
            process.env.RIPLEY_PUSH_PRICE = 'true';
            const { service, sync, cliente, enlaces } = armar();
            service.onModuleInit();
            const descuento = { precio: 20, desde: '2026-11-09', hasta: null };
            await handlerDe(sync, 'ripley').pushInventory('p1', 'rp1', { conDescuento: true, descuento });
            expect(cliente.setInventory).toHaveBeenCalledWith(expect.anything(), expect.anything(), { stock: null, price: null, descuento });
            expect(enlaces[0]).toMatchObject({ salePrice: 20, salePriceOverride: 20, saleStartOverride: '2026-11-09', saleEndOverride: null });
            expect(enlaces[0].lastStockSynced).toBeUndefined();
            expect(enlaces[0].lastPriceSynced).toBeUndefined();
        });

        it('quitar el descuento lo borra de la cuenta', async () => {
            process.env.RIPLEY_PUSH_ENABLED = 'true';
            process.env.RIPLEY_PUSH_SKUS = '*';
            process.env.RIPLEY_PUSH_PRICE = 'true';
            const { service, sync, cliente, enlaces } = armar();
            service.onModuleInit();
            await handlerDe(sync, 'ripley').pushInventory('p1', 'rp1', { conDescuento: true, descuento: { precio: null } });
            expect(cliente.setInventory).toHaveBeenCalledWith(expect.anything(), expect.anything(), { stock: null, price: null, descuento: { precio: null } });
            expect(enlaces[0]).toMatchObject({ salePrice: null, salePriceOverride: null, saleStartOverride: null, saleEndOverride: null });
        });

        it('un descuento con RIPLEY_PUSH_PRICE apagado queda «omitido» y no se manda', async () => {
            process.env.RIPLEY_PUSH_ENABLED = 'true';
            process.env.RIPLEY_PUSH_SKUS = '*';
            delete process.env.RIPLEY_PUSH_PRICE;
            const { service, sync, cliente } = armar();
            service.onModuleInit();
            const r = await handlerDe(sync, 'ripley').pushInventory('p1', 'rp1', { conDescuento: true, descuento: { precio: 20 } });
            expect(cliente.setInventory).not.toHaveBeenCalled();
            expect(r).toEqual({ omitido: expect.stringContaining('precios') });
        });

        it('una edición de stock y precio a la vez manda los dos', async () => {
            process.env.RIPLEY_PUSH_ENABLED = 'true';
            process.env.RIPLEY_PUSH_SKUS = '*';
            process.env.RIPLEY_PUSH_PRICE = 'true';
            const { service, sync, cliente } = armar();
            service.onModuleInit();
            await handlerDe(sync, 'ripley').pushInventory('p1', 'rp1', { conPrecio: true, conStock: true });
            expect(cliente.setInventory).toHaveBeenCalledWith(expect.anything(), expect.anything(), { stock: 4, price: 30 });
        });
    });

    it('los demás canales siguen recibiendo su stock', async () => {
        const producto = { id: 'p1', sku: 'REL-01', name: 'Reloj', stock: 5, price: 30 };
        const enlace = { id: 'e1', marketplace: 'woocommerce', product: producto, connection: { id: 'wc1' }, syncStatus: 'published', externalId: '10', variationId: null };
        const { service, sync, cliente } = construir({ conexiones: [cuenta()], productos: [producto], enlaces: [enlace] });
        service.onModuleInit();

        await handlerDe(sync, 'woocommerce').pushInventory('p1', 'wc1');

        expect(cliente.setInventory).toHaveBeenCalledTimes(1);
    });
});

describe('Ripley: categoría al importar', () => {
    it('guarda la de la oferta solo donde el producto no tiene una', async () => {
        const productos = [
            { id: 'p1', sku: '100507', name: 'Proyector', stock: 1, price: 10, marketplaceIds: { falabella_category_id: '9' }, store: { id: 't1' } },
            { id: 'p2', sku: '100508', name: 'Laptop', stock: 1, price: 10, marketplaceIds: { ripley_category_id: 'R1' }, store: { id: 't1' } },
        ];
        const { service, cliente } = construir({ conexiones: [cuentaRipley()], productos });
        const oferta = (sku: string) => fila({ sku, externalId: sku, categoryCode: 'R140100', categoryLabel: 'Proyectores' });
        cliente.listListings.mockResolvedValue({ rows: [oferta('100507'), oferta('100508')], sinSku: 0, productos: 2, incompleto: false });

        await service.importListings(SCOPE, 'ripley', undefined, {});

        expect(productos[0].marketplaceIds).toEqual({ falabella_category_id: '9', ripley_category_id: 'R140100', ripley_category_path: 'Proyectores' });
        expect(productos[1].marketplaceIds).toEqual({ ripley_category_id: 'R1' });
    });
});

describe('Ripley: nombre, marca y descripción al importar', () => {
    it('se guardan como datos de Ripley, sin pisar lo escrito ni el contenido general', async () => {
        const productos = [
            { id: 'p1', sku: 'A-1', name: 'Mi nombre', description: 'La mía', stock: 1, price: 10, aiAttributes: { brand: 'EPSON' }, store: { id: 't1' } },
            { id: 'p2', sku: 'A-2', name: 'Otro', stock: 1, price: 10, aiAttributes: { ripley: { name: 'Escrito en Synkro' } }, store: { id: 't1' } },
        ];
        const { service, cliente } = construir({ conexiones: [cuentaRipley()], productos });
        const oferta = (sku: string) => fila({ sku, externalId: sku, title: 'PROYECTOR EPSON 119W', brand: 'Epson', productDescription: 'Proyector WXGA' });
        cliente.listListings.mockResolvedValue({ rows: [oferta('A-1'), oferta('A-2')], sinSku: 0, productos: 2, incompleto: false });

        await service.importListings(SCOPE, 'ripley', undefined, {});

        expect(productos[0]).toMatchObject({ name: 'Mi nombre', description: 'La mía', aiAttributes: { brand: 'EPSON', ripley: { name: 'PROYECTOR EPSON 119W', brand: 'Epson', description: 'Proyector WXGA' } } });
        expect((productos[1] as any).aiAttributes.ripley).toEqual({ name: 'Escrito en Synkro', brand: 'Epson', description: 'Proyector WXGA' });
    });
});

describe('Ripley: variantes al importar', () => {
    const ofertaDe = (sku: string, titulo: string, grupo: string | null, over: Partial<ChannelListingRow> = {}) =>
        fila({ sku, externalId: sku, title: titulo, groupKey: grupo, ...over });
    const lectura = (rows: ChannelListingRow[]) => ({ rows, sinSku: 0, productos: rows.length, incompleto: false });
    const rows = [
        ofertaDe('LCH-1', 'LONCHERA ROSADA TÉRMICA', 'PMP1'),
        ofertaDe('LCH-2', 'LONCHERA NEGRO TÉRMICA', 'PMP1'),
        ofertaDe('MOR-1', 'MORRAL DESSY', 'PMP2'),
        ofertaDe('MOR-2', 'MORRAL DESSY', 'PMP2'),
        ofertaDe('SOLO-1', 'CANGURO', 'PMP3'),
    ];
    const falsoAgrupador = () => ({
        aplicar: jest.fn(async () => ({ gruposCreados: 1, gruposActualizados: 0, variantesAgrupadas: 2, omitidos: [] })),
        aplicarManuales: jest.fn(async () => ({ gruposCreados: 1, gruposActualizados: 0, variantesAgrupadas: 2, omitidos: [] })),
    });

    it('la vista previa propone las familias, deja sin resolver las que no dicen en qué se diferencian y no escribe nada', async () => {
        const variantImport = falsoAgrupador();
        const { service, cliente, productos } = construir({ conexiones: [cuentaRipley()], variantImport });
        cliente.listListings.mockResolvedValue(lectura(rows));

        const r = await service.importListings(SCOPE, 'ripley', undefined, { dryRun: true });

        expect(r.variantes).toMatchObject({ grupos: 1, variantes: 2 });
        expect(r.variantes?.ejemplos[0]).toMatchObject({ parentSku: 'PMP1', nombre: 'LONCHERA TÉRMICA' });
        expect(r.variantes?.sinResolver.map((g) => g.parentSku)).toEqual(['PMP2']);
        expect(productos).toHaveLength(0);
        expect(variantImport.aplicar).not.toHaveBeenCalled();
    });

    it('las fichas sin resolver llevan la foto que Ripley da de cada producto', async () => {
        const { service, cliente } = construir({ conexiones: [cuentaRipley()], variantImport: falsoAgrupador() });
        cliente.listListings.mockResolvedValue(lectura([
            ofertaDe('MOR-1', 'MORRAL DESSY', 'PMP2', { productSku: 'PMP2-1' }),
            ofertaDe('MOR-2', 'MORRAL DESSY', 'PMP2', { productSku: 'PMP2-2' }),
        ]));
        cliente.fotosDeProductos.mockResolvedValue(new Map([['PMP2-1', 'https://x.mirakl.net/a.webp'], ['PMP2-2', 'https://x.mirakl.net/b.webp']]));

        const r = await service.importListings(SCOPE, 'ripley', undefined, { dryRun: true });

        expect(r.variantes?.sinResolver[0].fichas?.map((f) => f.imagen)).toEqual(['https://x.mirakl.net/a.webp', 'https://x.mirakl.net/b.webp']);
    });

    it('sugiere colores solo con fotos de Mirakl y con un máximo de familias', async () => {
        const { service } = construir({ conexiones: [cuentaRipley()] });
        const coloresConIA = jest.fn(async (f: any[]) => f.map((x) => ({ parentSku: x.parentSku, colores: {} })));
        (service as any).sync.coloresConIA = coloresConIA;
        const fam = (n: string) => ({ parentSku: n, fichas: [{ sku: 'a', nombre: 'a', imagen: 'https://x.mirakl.net/a.jpg' }, { sku: 'b', nombre: 'b', imagen: 'https://evil.com/b.jpg' }] });
        await service.sugerirColoresDeRipley(Array.from({ length: 12 }, (_, i) => fam('F' + i)));
        const enviadas = coloresConIA.mock.calls[0][0];
        expect(enviadas).toHaveLength(8);
        expect(enviadas[0].fichas[1].imagen).toBe('');
    });

    it('al importar crea los productos y los agrupa en el mismo paso, sobre los productos recién creados', async () => {
        const variantImport = falsoAgrupador();
        const { service, cliente, productos } = construir({ conexiones: [cuentaRipley()], variantImport });
        cliente.listListings.mockResolvedValue(lectura(rows));

        const r = await service.importListings(SCOPE, 'ripley', undefined, {});

        expect(productos).toHaveLength(5);
        expect(variantImport.aplicar).toHaveBeenCalledTimes(1);
        const [, grupos, vinculados] = variantImport.aplicar.mock.calls[0] as any[];
        expect(grupos.map((g: any) => g.parentSku)).toEqual(['PMP1']);
        expect([...vinculados.keys()].sort()).toEqual(['LCH-1', 'LCH-2', 'MOR-1', 'MOR-2', 'SOLO-1']);
        expect(vinculados.get('LCH-1')).toBe(productos.find((p) => p.sku === 'LCH-1'));
        expect(r.variantes?.aplicado).toMatchObject({ gruposCreados: 1 });
    });

    it('las familias estructuradas a mano se agrupan también, y mandan sobre la automática de la misma familia', async () => {
        const variantImport = falsoAgrupador();
        const { service, cliente } = construir({ conexiones: [cuentaRipley()], variantImport });
        cliente.listListings.mockResolvedValue(lectura(rows));
        const manual = { parentSku: 'PMP1', name: 'Lonchera', axes: ['Color'], variants: [{ sellerSku: 'LCH-1', values: { Color: 'Rosa' } }, { sellerSku: 'LCH-2', values: { Color: 'Negro' } }] };

        const r = await service.importListings(SCOPE, 'ripley', undefined, { gruposManuales: [manual] });

        expect(variantImport.aplicar).not.toHaveBeenCalled(); // la única familia automática era la manual
        expect(variantImport.aplicarManuales).toHaveBeenCalledWith(SCOPE, [manual], expect.any(Map));
        expect(r.variantes?.manuales).toMatchObject({ gruposCreados: 1 });
    });

    it('los otros canales no agrupan ni traen el bloque de variantes', async () => {
        const variantImport = falsoAgrupador();
        const { service, cliente } = construir({ conexiones: [cuenta()], variantImport });
        cliente.listListings.mockResolvedValue(lectura([ofertaDe('A', 'X ROJO', 'G'), ofertaDe('B', 'X AZUL', 'G')]));

        const r = await service.importListings(SCOPE, 'woocommerce', undefined, {});

        expect(r.variantes).toBeUndefined();
        expect(variantImport.aplicar).not.toHaveBeenCalled();
    });
});

describe('enlazar UN producto con SU oferta de Ripley', () => {
    const oferta = { shop_sku: 'BP000007', offer_id: 10407700, active: true, quantity: 4, price: 99, product_title: 'LONCHERA', product_sku: 'PMP20001875887-1', currency_iso_code: 'PEN' };

    it('guarda solo el vínculo (oferta, estado, stock y precio) sin crear productos ni importar el resto', async () => {
        const producto = { id: 'p1', sku: 'BP000007', store: { id: 't1' } };
        const { service, cliente, sync, productos, enlaces } = construir({ conexiones: [cuenta({ id: 'rp1', marketplace: 'ripley' })], productos: [producto] });
        sync.findScopedProduct = jest.fn(async () => producto);
        cliente.ofertaPorSku = jest.fn(async () => oferta);

        const r = await service.enlazarOfertaDeRipley(SCOPE, 'p1');

        expect(cliente.ofertaPorSku).toHaveBeenCalledWith(expect.anything(), 'BP000007');
        expect(cliente.listListings).not.toHaveBeenCalled();
        expect(r).toMatchObject({ enlazado: true, sku: 'BP000007', offerId: '10407700', estado: 'published', stock: 4, precio: 99 });
        expect(enlaces).toHaveLength(1);
        expect(enlaces[0]).toMatchObject({ marketplace: 'ripley', externalId: '10407700', syncStatus: 'published', lastStockSynced: 4 });
        expect(productos).toHaveLength(1);
    });

    it('si la oferta que devuelve Ripley no es de ese SKU, no enlaza nada', async () => {
        const producto = { id: 'p1', sku: 'BP000007', store: { id: 't1' } };
        const { service, cliente, sync, enlaces } = construir({ conexiones: [cuenta({ id: 'rp1', marketplace: 'ripley' })], productos: [producto] });
        sync.findScopedProduct = jest.fn(async () => producto);
        cliente.ofertaPorSku = jest.fn(async () => ({ ...oferta, shop_sku: 'OTRO' }));
        await expect(service.enlazarOfertaDeRipley(SCOPE, 'p1')).rejects.toThrow('no corresponde al SKU');
        expect(enlaces).toHaveLength(0);
    });

    it('si Ripley no tiene esa oferta, falla sin enlazar', async () => {
        const producto = { id: 'p1', sku: 'BP000007', store: { id: 't1' } };
        const { service, cliente, sync, enlaces } = construir({ conexiones: [cuenta({ id: 'rp1', marketplace: 'ripley' })], productos: [producto] });
        sync.findScopedProduct = jest.fn(async () => producto);
        cliente.ofertaPorSku = jest.fn(async () => { throw new BadRequestException('Ripley no tiene una oferta con el SKU «BP000007» en esta cuenta.'); });
        await expect(service.enlazarOfertaDeRipley(SCOPE, 'p1')).rejects.toThrow('no tiene una oferta');
        expect(enlaces).toHaveLength(0);
    });
});

describe('Ripley: un envío que espera su aprobación', () => {
    const cuentaRipley = () => cuenta({ id: 'rp1', marketplace: 'ripley', secrets: { site: 'x.mirakl.net' } });
    const producto = { id: 'p1', sku: 'PSI-0001', stock: 1, price: 1000, aiAttributes: { ripley_envio: { importId: 77, productImportId: 88, enviadoEn: '2026-11-17T18:00:00Z' } } };
    const enviado = (over: any = {}) => ({ id: 'e1', marketplace: 'ripley', externalId: '', variationId: null, syncStatus: 'pending', lastStockSynced: null, product: producto, connection: { id: 'rp1' }, ...over });

    it('mientras Ripley no tenga la oferta, sigue en proceso (no es «ausente» ni se pausa)', async () => {
        const { service, cliente, enlaces } = construir({ conexiones: [cuentaRipley()], productos: [producto], enlaces: [enviado()] });
        cliente.estadoDeImportacion = jest.fn(async () => ({ status: 'COMPLETE', lines_in_error: 0 }));
        cliente.estadoDeProductos = jest.fn(async () => ({ import_status: 'RUNNING', transform_lines_in_error: 0 }));
        const r = await service.refresh(cuentaRipley() as any);
        expect(r.ausentes).toBe(0);
        expect(enlaces[0].syncStatus).toBe('pending');
    });

    it('si Ripley rechazó el envío, pasa a error con el motivo', async () => {
        const { service, cliente, enlaces } = construir({ conexiones: [cuentaRipley()], productos: [producto], enlaces: [enviado()] });
        cliente.estadoDeImportacion = jest.fn(async () => ({ status: 'COMPLETE', lines_in_error: 0 }));
        cliente.estadoDeProductos = jest.fn(async () => ({ transform_lines_in_error: 1 }));
        cliente.reporteDeErrores = jest.fn(async () => ['Marca no permitida']);
        await service.refresh(cuentaRipley() as any);
        expect(enlaces[0]).toMatchObject({ syncStatus: 'error', lastError: expect.stringMatching(/Ripley rechazó el envío \(importación 77\): Marca no permitida/) });
    });

    it('cuando Ripley ya tiene la oferta, queda publicada con su id', async () => {
        const { service, cliente, enlaces } = construir({ conexiones: [cuentaRipley()], productos: [producto], enlaces: [enviado()] });
        cliente.listListings.mockResolvedValue({ rows: [fila({ sku: 'PSI-0001', externalId: '5551', stock: 1, regularPrice: 1000 })], sinSku: 0, productos: 1, incompleto: false });
        await service.refresh(cuentaRipley() as any);
        expect(enlaces[0]).toMatchObject({ syncStatus: 'published', externalId: '5551' });
    });
});

describe('contenido al importar de WooCommerce', () => {
    const contenido = { name: 'Reloj', description: '<p>De pared</p>', brand: 'Casio', atributos: { Material: 'Metal' } };
    const lectura = (skus: string[]) => ({ rows: skus.map((sku) => fila({ sku, contenido })), sinSku: 0, productos: skus.length, incompleto: false });
    const yaImportado = () => ({ id: 'p1', sku: 'REL-01', name: 'Mío', stock: 20, price: 100, aiAttributes: { brand: 'La mía' }, store: { id: 't1' } }) as any;

    it('a un producto que ya existe le completa solo lo vacío', async () => {
        const productos = [yaImportado()];
        const { service, cliente } = construir({ conexiones: [cuenta()], productos });
        cliente.listListings.mockResolvedValue(lectura(['REL-01']));

        const r = await service.importListings(SCOPE, 'woocommerce', undefined);

        expect(r.contenido).toMatchObject({ conDescripcion: 1, conMarca: 1, productosCompletados: 1 });
        expect(productos[0]).toMatchObject({ name: 'Mío', price: 100, stock: 20, aiAttributes: { brand: 'La mía', descriptionHtml: '<p>De pared</p>', Material: 'Metal' } });
    });

    it('«solo completar» no crea productos ni toca los enlaces', async () => {
        const productos = [yaImportado()];
        const enlaces: any[] = [];
        const { service, cliente } = construir({ conexiones: [cuenta()], productos, enlaces });
        cliente.listListings.mockResolvedValue(lectura(['REL-01', 'NUEVO']));

        const r = await service.importListings(SCOPE, 'woocommerce', undefined, { soloCompletar: true });

        expect(r).toMatchObject({ enlazadas: 0, contenido: { productosCompletados: 1 } });
        expect(productos).toHaveLength(1);
        expect(enlaces).toHaveLength(0);
        expect(productos[0].aiAttributes.descriptionHtml).toBe('<p>De pared</p>');
    });
});

describe('variaciones de WooCommerce al importar', () => {
    const variacion = (sku: string, talla: string) => fila({ sku, externalId: '20', variationId: sku, title: 'Polo', variation: `Talla: ${talla}`, opciones: { Talla: talla }, parentSku: 'POLO' });
    const rows = [variacion('POLO-S', 'S'), variacion('POLO-M', 'M')];
    const lectura = { rows, sinSku: 0, productos: 1, incompleto: false };
    const producto = (id: string, sku: string, group: any = null) => ({ id, sku, name: sku, stock: 1, price: 10, group, store: { id: 't1' } }) as any;
    const armar = (productos: any[]) => {
        const variantImport = { aplicar: jest.fn(async () => ({ gruposCreados: 1, gruposActualizados: 0, variantesAgrupadas: 2, omitidos: [] })), aplicarManuales: jest.fn() };
        const armado = construir({ conexiones: [cuenta()], productos, variantImport });
        armado.cliente.listListings.mockResolvedValue(lectura);
        return { ...armado, variantImport };
    };

    it('la vista previa los propone y la importación los agrupa, también los ya importados', async () => {
        const { service, variantImport } = armar([producto('p1', 'POLO-S'), producto('p2', 'POLO-M')]);

        const vista = await service.importListings(SCOPE, 'woocommerce', undefined, { dryRun: true });
        expect(vista.variantes).toMatchObject({ grupos: 1, variantes: 2 });
        expect(variantImport.aplicar).not.toHaveBeenCalled();

        await service.importListings(SCOPE, 'woocommerce', undefined, {});
        const [, grupos] = variantImport.aplicar.mock.calls[0] as any[];
        expect(grupos[0]).toMatchObject({ parentSku: 'POLO', axes: [{ name: 'Talla', values: ['S', 'M'] }] });
    });

    it('lo que ya está agrupado no se vuelve a proponer ni se mueve', async () => {
        const { service, variantImport } = armar([producto('p1', 'POLO-S', { id: 'g' }), producto('p2', 'POLO-M', { id: 'g' })]);

        const r = await service.importListings(SCOPE, 'woocommerce', undefined, {});

        expect(r.variantes).toMatchObject({ grupos: 0, yaAgrupadas: 1 });
        expect(variantImport.aplicar).not.toHaveBeenCalled();
    });
});
