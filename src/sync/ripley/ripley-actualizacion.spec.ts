import { RipleyActualizacionService, ESPERA_PARA_JUNTAR_CAMBIOS_MS, MAX_REINTENTOS } from './ripley-actualizacion.service';
import { RipleyTurnos, ESPERA_ENTRE_ENVIOS_MS } from './ripley-turnos';
import { columnasDeOfertaVigente } from './ripley-oferta';
import { filaDeRipley } from './ripley-publicacion';

class RedisFalso {
    conjuntos = new Map<string, Set<string>>();
    claves = new Map<string, string>();
    hashes = new Map<string, Record<string, number>>();
    async sadd(k: string, ...v: string[]) { const s = this.conjuntos.get(k) ?? new Set(); v.forEach((x) => s.add(x)); this.conjuntos.set(k, s); return v.length; }
    async scard(k: string) { return this.conjuntos.get(k)?.size ?? 0; }
    async expire() { return 1; }
    async get(k: string) { return this.claves.get(k) ?? null; }
    async set(k: string, v: string) { this.claves.set(k, v); return 'OK'; }
    async hincrby(k: string, f: string, n: number) { const h = this.hashes.get(k) ?? {}; h[f] = (h[f] ?? 0) + n; this.hashes.set(k, h); return h[f]; }
    multi() {
        const pasos: (() => unknown)[] = [];
        const tx: any = {
            smembers: (k: string) => { pasos.push(() => [...(this.conjuntos.get(k) ?? [])]); return tx; },
            del: (k: string) => { pasos.push(() => this.conjuntos.delete(k)); return tx; },
            exec: async () => pasos.map((p) => [null, p()]),
        };
        return tx;
    }
}

const enlace = (over: any = {}) => ({ id: 'l1', connection: { id: 'c1', status: 'active' }, product: { id: 'p1', sku: 'BP1', marketplaceIds: { ripley_category_id: 'R1' } }, ...over });

function armar(enlaces: any[] = [enlace()]) {
    const redis = new RedisFalso();
    const turnos = new RipleyTurnos(redis as any);
    const repo = { find: jest.fn(async () => enlaces) };
    const publicacion = {
        publicarLote: jest.fn(async () => ({ importId: 9, productImportId: 10, enviados: [{ id: 'p1', sku: 'BP1' }], rechazados: [], porReintentar: [], genericos: [] })),
        estado: jest.fn(async () => ({ resumen: 'listo', errores: { ofertas: [], productos: [] } })),
    };
    const avisos = { notify: jest.fn(async () => undefined) };
    const trabajos = new Map<string, any>();
    const cola = {
        getJob: jest.fn(async (id: string) => trabajos.get(id) ?? null),
        add: jest.fn(async (nombre: string, datos: any, opts: any) => { if (opts?.jobId) trabajos.set(opts.jobId, { timestamp: Date.now(), opts, isActive: async () => false }); return { name: nombre, data: datos }; }),
    };
    const servicio = new RipleyActualizacionService(repo as any, publicacion as any, turnos, avisos as any, redis as any, cola as any);
    return { servicio, redis, turnos, publicacion, avisos, cola };
}
const scope = { userId: 'u', storeId: 's' };
const encender = () => { process.env.RIPLEY_PUBLISH_ENABLED = 'true'; process.env.RIPLEY_PUBLISH_SKUS = 'BP1'; };
afterEach(() => { delete process.env.RIPLEY_PUBLISH_ENABLED; delete process.env.RIPLEY_PUBLISH_SKUS; });

describe('actualización automática de Ripley al guardar la ficha', () => {
    it('un producto que no está publicado en Ripley no programa nada', async () => {
        encender();
        expect(await armar([]).servicio.programar(scope, 'p1')).toBeNull();
    });

    it('sin el envío encendido, sin SKU habilitado o sin categoría, lo dice y no programa', async () => {
        const { servicio, cola } = armar();
        expect(await servicio.programar(scope, 'p1')).toMatchObject({ estado: 'omitido', motivo: expect.stringContaining('apagado') });
        encender();
        process.env.RIPLEY_PUBLISH_SKUS = 'OTRO';
        expect(await servicio.programar(scope, 'p1')).toMatchObject({ estado: 'omitido', motivo: expect.stringContaining('habilitado') });
        encender();
        const sinCategoria = armar([enlace({ product: { id: 'p1', sku: 'BP1', marketplaceIds: {} } })]);
        expect(await sinCategoria.servicio.programar(scope, 'p1')).toMatchObject({ estado: 'omitido', motivo: expect.stringContaining('categoría') });
        expect(cola.add).not.toHaveBeenCalled();
    });

    it('guarda varias veces y sale UN solo envío, a la hora que toca', async () => {
        encender();
        const { servicio, cola, redis } = armar();
        const a = await servicio.programar(scope, 'p1');
        const b = await servicio.programar(scope, 'p1');
        expect(cola.add).toHaveBeenCalledTimes(1);
        expect(cola.add.mock.calls[0][2]).toMatchObject({ jobId: 'ripley-actualizar-c1', delay: ESPERA_PARA_JUNTAR_CAMBIOS_MS });
        expect(a).toMatchObject({ estado: 'programado', esperando: 1 });
        expect(b).toMatchObject({ estado: 'programado' });
        expect(await redis.scard('ripley:actualizar:c1')).toBe(1);
    });

    it('si hace poco salió un envío, espera el turno completo de Ripley', async () => {
        encender();
        const { servicio, cola, turnos } = armar();
        await turnos.marcarEnvio('c1');
        await servicio.programar(scope, 'p1');
        const delay = cola.add.mock.calls[0][2].delay;
        expect(delay).toBeGreaterThan(ESPERA_ENTRE_ENVIOS_MS - 5_000);
        expect(delay).toBeLessThanOrEqual(ESPERA_ENTRE_ENVIOS_MS);
    });

    it('el envío manda todo lo pendiente junto, en modo actualización, y avisa y programa la revisión', async () => {
        encender();
        const { servicio, publicacion, cola, avisos, redis } = armar();
        await redis.sadd('ripley:actualizar:c1', 'p1', 'p2');
        const r = await servicio.ejecutar({ connectionId: 'c1', storeId: 's', userId: 'u' });
        expect(publicacion.publicarLote).toHaveBeenCalledWith(scope, expect.arrayContaining(['p1', 'p2']), 'c1', { actualizacion: true });
        expect(r.enviados).toBe(1);
        expect(avisos.notify).toHaveBeenCalledWith('u', expect.objectContaining({ title: 'Actualización enviada a Ripley', marketplace: 'ripley' }));
        expect(cola.add).toHaveBeenCalledWith('revisar', expect.objectContaining({ importId: 9, productImportId: 10 }), expect.objectContaining({ delay: 10 * 60_000 }));
        expect(await redis.scard('ripley:actualizar:c1')).toBe(0);
    });

    it('lo que no salió por el límite o por un envío anterior en proceso vuelve a la cola, y tras muchos intentos se avisa', async () => {
        encender();
        const { servicio, publicacion, cola, avisos, redis } = armar();
        publicacion.publicarLote.mockResolvedValue({ importId: null, enviados: [], rechazados: [], porReintentar: ['p1'], genericos: [] } as any);
        await redis.sadd('ripley:actualizar:c1', 'p1');
        const r = await servicio.ejecutar({ connectionId: 'c1', storeId: 's', userId: 'u' });
        expect(r.porReintentar).toBe(1);
        expect(await redis.scard('ripley:actualizar:c1')).toBe(1);
        expect(cola.add).toHaveBeenCalledWith('actualizar', expect.anything(), expect.objectContaining({ delay: ESPERA_ENTRE_ENVIOS_MS }));

        redis.hashes.set('ripley:actualizar-intentos:c1', { p1: MAX_REINTENTOS });
        const ultimo = await servicio.ejecutar({ connectionId: 'c1', storeId: 's', userId: 'u' });
        expect(ultimo.rechazados).toBe(1);
        expect(avisos.notify).toHaveBeenCalledWith('u', expect.objectContaining({ title: 'No se pudo actualizar en Ripley' }));
    });

    it('un producto rechazado (datos que faltan) se avisa con su motivo', async () => {
        encender();
        const { servicio, publicacion, avisos, redis } = armar();
        publicacion.publicarLote.mockResolvedValue({ importId: null, enviados: [], rechazados: [{ id: 'p1', sku: 'BP1', motivo: 'Falta el dato obligatorio «Color».' }], porReintentar: [], genericos: [] } as any);
        await redis.sadd('ripley:actualizar:c1', 'p1');
        await servicio.ejecutar({ connectionId: 'c1', storeId: 's', userId: 'u' });
        expect(avisos.notify).toHaveBeenCalledWith('u', expect.objectContaining({ body: expect.stringContaining('BP1: Falta el dato obligatorio «Color».') }));
    });

    it('la revisión avisa cómo terminó y, si Ripley sigue procesando, vuelve a mirar más tarde', async () => {
        const { servicio, publicacion, cola, avisos } = armar();
        const t = { connectionId: 'c1', storeId: 's', userId: 'u', importId: 9, productImportId: 10, skus: ['BP1'], intento: 0 };
        publicacion.estado.mockResolvedValueOnce({ resumen: 'en-curso', errores: { ofertas: [], productos: [] } } as any);
        expect((await servicio.revisar(t)).resumen).toBe('en-curso');
        expect(cola.add).toHaveBeenCalledWith('revisar', expect.objectContaining({ intento: 1 }), expect.anything());
        await servicio.revisar(t);
        expect(avisos.notify).toHaveBeenCalledWith('u', expect.objectContaining({ title: 'Ripley procesó la actualización' }));
        publicacion.estado.mockResolvedValueOnce({ resumen: 'con-errores', errores: { ofertas: ['Línea 2: precio inválido'], productos: [] } } as any);
        await servicio.revisar(t);
        expect(avisos.notify).toHaveBeenCalledWith('u', expect.objectContaining({ title: 'Ripley encontró errores en la actualización', body: expect.stringContaining('precio inválido') }));
    });
});

describe('la oferta vigente en el archivo de actualización', () => {
    const viva = {
        shop_sku: 'BP1', price: 80, quantity: 7, state_code: '11', leadtime_to_ship: 2, min_quantity_alert: 1,
        logistic_class: { code: 'XL', label: 'XL' }, all_prices: [{ unit_origin_price: 100 }],
        discount: { discount_price: 80, origin_price: 100, start_date: '2026-12-01T05:00:00Z', end_date: '2026-12-31T05:00:00Z' },
    };

    it('lleva el precio de lista, el stock y el descuento tal como están en Ripley', () => {
        expect(columnasDeOfertaVigente(viva)).toMatchObject({
            price: '100', quantity: '7', state: '11', 'logistic-class': 'XL', 'leadtime-to-ship': '2',
            'discount-price': '80', 'discount-start-date': '2026-12-01T05:00:00Z', 'discount-end-date': '2026-12-31T05:00:00Z',
        });
    });

    it('sin descuento deja vacías las columnas de descuento; con precios por canal no se toca la oferta', () => {
        expect(columnasDeOfertaVigente({ shop_sku: 'A', price: 50, quantity: 0, state_code: '11' })).toMatchObject({ price: '50', quantity: '0', 'discount-price': '' });
        expect(() => columnasDeOfertaVigente({ ...viva, all_prices: [{ channel_code: 'web', unit_origin_price: 100 }] })).toThrow('precios por canal');
    });

    it('la fila del archivo usa esa oferta en vez del precio y el stock de Synkro', () => {
        const fila = filaDeRipley({ sku: 'BP1', precio: 999, stock: 1, imagenes: ['https://x/a.jpg'], atributos: {}, ofertaVigente: columnasDeOfertaVigente(viva) } as any, []);
        expect(fila).toMatchObject({ price: '100', quantity: '7', 'discount-price': '80', 'update-delete': 'UPDATE' });
    });
});
