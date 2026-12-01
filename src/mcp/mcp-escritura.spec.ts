import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { BadRequestException } from '@nestjs/common';
import axios from 'axios';
import { PERMISOS_MCP, PERMISOS_MCP_POR_DEFECTO } from './api-keys.service';
import { descargarImagenes, enlaceDeImagen, esDireccionPublica } from './imagenes-seguras';
import { MAX_ESCRITURAS_POR_HORA, MAX_IA_POR_DIA, McpEscriturasService } from './mcp-escrituras.service';
import { HERRAMIENTAS } from './mcp-tools';
import { HERRAMIENTAS_DE_CANALES, HERRAMIENTAS_DE_ESCRITURA } from './mcp-write-tools';
import { McpService } from './mcp.service';
import { HERRAMIENTAS_DE_TIENDA_EN_PLATAFORMA } from './platform-tools';

function redisFalso() {
    const datos = new Map<string, string>();
    return {
        datos,
        set: jest.fn(async (k: string, v: string, ...a: any[]) => { if (a.includes('NX') && datos.has(k)) return null; datos.set(k, v); return 'OK'; }),
        get: jest.fn(async (k: string) => datos.get(k) ?? null),
        del: jest.fn(async (k: string) => { datos.delete(k); return 1; }),
        incr: jest.fn(async (k: string) => { const n = Number(datos.get(k) ?? 0) + 1; datos.set(k, String(n)); return n; }),
        expire: jest.fn(async () => 1),
    };
}

function registroFalso() {
    const filas: any[] = [];
    return {
        filas,
        create: jest.fn((x) => x),
        save: jest.fn(async (x) => { const f = { id: `r${filas.length + 1}`, ...x }; filas.push(f); return f; }),
        update: jest.fn(async ({ id }, cambios) => { Object.assign(filas.find((f) => f.id === id), cambios); }),
        find: jest.fn(async () => filas),
    };
}

const acceso: any = { keyId: 'k1', keyName: 'Clave', userId: 'u1', storeId: 's1', role: 'owner', permissions: ['productos.ver', 'productos.editar'] };
const escritura = (extra: any = {}) => ({ herramienta: 'crear_producto', args: { name: 'A' }, resumen: { name: 'A' }, unaSolaVez: true, ...extra });

describe('registro, topes y repeticiones de las escrituras', () => {
    const montar = () => { const redis = redisFalso(); const registro = registroFalso(); return { redis, registro, servicio: new McpEscriturasService(redis as any, registro as any) }; };

    it('anota antes de ejecutar y cierra como hecho', async () => {
        const { servicio, registro } = montar();
        await servicio.ejecutar(acceso, escritura(), async () => { expect(registro.filas[0].estado).toBe('pendiente'); return { id: 'p1' }; });
        expect(registro.filas[0]).toMatchObject({ estado: 'hecho', tool: 'crear_producto', keyId: 'k1', storeId: 's1', resumen: { name: 'A', id: 'p1' } });
    });

    it('la misma creación repetida no crea dos veces, aunque cambie el orden de los datos', async () => {
        const { servicio } = montar();
        const hacer = jest.fn(async () => ({ id: 'p1' }));
        await servicio.ejecutar(acceso, escritura({ args: { a: 1, b: 2 } }), hacer);
        const r: any = await servicio.ejecutar(acceso, escritura({ args: { b: 2, a: 1 } }), hacer);
        expect(hacer).toHaveBeenCalledTimes(1);
        expect(r).toMatchObject({ id: 'p1', repetida: expect.any(String) });
    });

    it('si falla, queda anotado el error y se puede reintentar', async () => {
        const { servicio, registro } = montar();
        await expect(servicio.ejecutar(acceso, escritura(), async () => { throw new BadRequestException('SKU repetido'); })).rejects.toThrow('SKU repetido');
        expect(registro.filas[0]).toMatchObject({ estado: 'error', mensaje: 'SKU repetido' });
        await expect(servicio.ejecutar(acceso, escritura(), async () => ({ id: 'p2' }))).resolves.toEqual({ id: 'p2' });
    });

    it('una edición repetida SÍ se vuelve a aplicar (A, B y otra vez A)', async () => {
        const { servicio } = montar();
        const hacer = jest.fn(async () => ({ id: 'p1' }));
        await servicio.ejecutar(acceso, escritura({ unaSolaVez: false }), hacer);
        await servicio.ejecutar(acceso, escritura({ unaSolaVez: false }), hacer);
        expect(hacer).toHaveBeenCalledTimes(2);
    });

    it('corta al pasar el tope por hora y el de IA por día', async () => {
        const { servicio } = montar();
        const hacer = jest.fn(async () => ({}));
        for (let i = 0; i < MAX_ESCRITURAS_POR_HORA; i++) await servicio.ejecutar(acceso, escritura({ args: { i } }), hacer);
        await expect(servicio.ejecutar(acceso, escritura({ args: { i: 'otra' } }), hacer)).rejects.toThrow(/máximo/);
        expect(hacer).toHaveBeenCalledTimes(MAX_ESCRITURAS_POR_HORA);

        const ia = montar();
        for (let i = 0; i < MAX_IA_POR_DIA; i++) await ia.servicio.ejecutar(acceso, escritura({ usaIa: true, unaSolaVez: false }), hacer);
        await expect(ia.servicio.ejecutar(acceso, escritura({ usaIa: true, unaSolaVez: false }), hacer)).rejects.toThrow(/IA/);
    });

    it('sin Redis o sin registro no se escribe', async () => {
        const hacer = jest.fn(async () => ({}));
        const roto = montar();
        roto.redis.set.mockRejectedValue(new Error('caído'));
        await expect(roto.servicio.ejecutar(acceso, escritura(), hacer)).rejects.toThrow(/no se pueden hacer cambios/);
        const sinRegistro = montar();
        sinRegistro.registro.save.mockRejectedValue(new Error('base caída'));
        await expect(sinRegistro.servicio.ejecutar(acceso, escritura(), hacer)).rejects.toThrow('base caída');
        expect(hacer).not.toHaveBeenCalled();
    });
});

describe('fotos por enlace', () => {
    it.each(['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:0a00:0001::1'])(
        '%s no es una dirección de internet', (ip) => expect(esDireccionPublica(ip)).toBe(false));

    it('las direcciones de internet sí', () => {
        expect(esDireccionPublica('8.8.8.8')).toBe(true);
        expect(esDireccionPublica('2606:4700:4700::1111')).toBe(true);
    });

    it.each(['http://ejemplo.com/a.jpg', 'file:///etc/passwd', 'https://localhost/a.jpg', 'https://redis.railway.internal/a', 'https://127.0.0.1/a.jpg', 'https://[::1]/a.jpg', 'https://2130706433/a.jpg', 'https://u:p@ejemplo.com/a.jpg', 'https://ejemplo.com:6379/', 'no es un enlace'])(
        'rechaza %s', (u) => expect(() => enlaceDeImagen(u)).toThrow(BadRequestException));

    it('descarga sin redirecciones ni proxy y solo acepta JPG', async () => {
        const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: Buffer.from('x'), headers: { 'content-type': 'image/jpeg' } } as any);
        await expect(descargarImagenes(['https://ejemplo.com/a.jpg'])).resolves.toHaveLength(1);
        expect(get.mock.calls[0][1]).toMatchObject({ maxRedirects: 0, proxy: false });
        get.mockResolvedValue({ data: Buffer.from('x'), headers: { 'content-type': 'text/html' } } as any);
        await expect(descargarImagenes(['https://ejemplo.com/a.jpg'])).rejects.toThrow(/no es una imagen JPG/);
        get.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:443'));
        await expect(descargarImagenes(['https://ejemplo.com/a.jpg'])).rejects.not.toThrow(/10\.0\.0\.5/);
        get.mockRestore();
    });
});

describe('herramientas de escritura', () => {
    it('cada una exige su permiso de escritura, ninguno va por defecto, y ninguna está en el MCP de plataforma', () => {
        expect(HERRAMIENTAS_DE_ESCRITURA.map((h) => h.name)).toEqual(['cambiar_precio_y_stock', 'cambiar_descuento', 'pausar_publicaciones', 'reanudar_publicaciones', 'pedir_publicacion', 'crear_enlace_para_fotos', 'crear_producto', 'crear_producto_con_variantes', 'agregar_variantes', 'editar_producto', 'generar_contenido_ia']);
        for (const h of HERRAMIENTAS_DE_ESCRITURA) {
            expect(h.permiso).toBe(['cambiar_precio_y_stock', 'cambiar_descuento'].includes(h.name) ? 'inventario.editar' : ['pausar_publicaciones', 'reanudar_publicaciones', 'pedir_publicacion'].includes(h.name) ? 'canales.publicar' : 'productos.editar');
            expect(h.escribe).toBe(true);
        }
        expect(PERMISOS_MCP).toContain('productos.editar');
        expect(PERMISOS_MCP_POR_DEFECTO).not.toContain('productos.editar');
        expect(PERMISOS_MCP_POR_DEFECTO).not.toContain('inventario.editar');
        expect(PERMISOS_MCP_POR_DEFECTO).not.toContain('canales.publicar');
        expect(PERMISOS_MCP).not.toContain('cambios.aprobar');
        const dePlataforma = HERRAMIENTAS_DE_TIENDA_EN_PLATAFORMA.map((h) => h.original);
        expect(dePlataforma).toEqual(HERRAMIENTAS);
        expect(dePlataforma.some((h: any) => h.escribe)).toBe(false);
    });

    async function conectar(permissions: string[], servicios: any) {
        const redis = redisFalso();
        const registro = registroFalso();
        const mcp = new McpService({} as any, servicios.products, {} as any, {} as any, {} as any, {} as any, servicios.changes, servicios.groups, servicios.upload, new McpEscriturasService(redis as any, registro as any), servicios.fotos ?? ({ yaSubidas: async () => new Set() } as any), servicios.sync, servicios.canales, servicios.publicacion);
        const [a, b] = InMemoryTransport.createLinkedPair();
        await mcp.crearServidor({ ...acceso, permissions }).connect(a);
        const cliente = new Client({ name: 'test', version: '1' });
        await cliente.connect(b);
        return { cliente, registro };
    }
    const texto = (r: any) => r.content[0].text as string;

    it('una clave de solo lectura no ve ni puede llamar las herramientas de escritura', async () => {
        const create = jest.fn();
        const { cliente } = await conectar(['productos.ver'], { products: { create } });
        const { tools } = await cliente.listTools();
        expect(tools.map((t) => t.name)).toEqual(['listar_productos', 'ver_producto']);
        const r: any = await cliente.callTool({ name: 'editar_producto', arguments: { id: '3f2b1c9e-8a4d-4f6b-9c1e-2d3a4b5c6d7e', name: 'x' } });
        expect(r.isError).toBe(true);
        expect(create).not.toHaveBeenCalled();
    });

    it('no edita un producto que está en un canal', async () => {
        const update = jest.fn();
        const products = { update, estadoParaEditarSinPublicar: jest.fn().mockResolvedValue({ name: 'X', groupId: null, vinculado: true }) };
        const { cliente, registro } = await conectar(['productos.editar'], { products });
        const r = await cliente.callTool({ name: 'editar_producto', arguments: { id: '3f2b1c9e-8a4d-4f6b-9c1e-2d3a4b5c6d7e', name: 'Nuevo' } });
        expect(texto(r)).toMatch(/vinculado a un canal/);
        expect(update).not.toHaveBeenCalled();
        expect(registro.filas[0].estado).toBe('error');
    });

    it('editar ignora precio, stock, SKU y fotos aunque vengan en la petición', async () => {
        const update = jest.fn().mockResolvedValue({ id: 'p', name: 'Nuevo', sku: 'S' });
        const products = { update, estadoParaEditarSinPublicar: jest.fn().mockResolvedValue({ name: 'X', groupId: null, vinculado: false }) };
        const { cliente } = await conectar(['productos.editar'], { products });
        await cliente.callTool({ name: 'editar_producto', arguments: { id: '3f2b1c9e-8a4d-4f6b-9c1e-2d3a4b5c6d7e', name: 'Nuevo', price: 1, stock: 999, sku: 'Z', images: ['https://x.com/a.jpg'] } });
        expect(update.mock.calls[0][1]).toEqual({ name: 'Nuevo' });
    });

    it('la IA solo completa lo vacío', async () => {
        const generateAIContent = jest.fn().mockResolvedValue({ aiTitle: 'T', llenado: ['título'] });
        const products = { generateAIContent, estadoParaEditarSinPublicar: jest.fn().mockResolvedValue({ name: 'X', groupId: null, vinculado: false }) };
        const { cliente } = await conectar(['productos.editar'], { products });
        await cliente.callTool({ name: 'generar_contenido_ia', arguments: { id: '3f2b1c9e-8a4d-4f6b-9c1e-2d3a4b5c6d7e' } });
        expect(generateAIContent.mock.calls[0][2]).toEqual({ soloVacio: true });
    });

    describe('precio y stock', () => {
        const ID = (n: number) => `3f2b1c9e-8a4d-4f6b-9c1e-2d3a4b5c6d7${n}`;
        const vinculo = (extra: any = {}) => ({ marketplace: 'falabella', estado: 'published', deLaTienda: true, precioPropio: null, ...extra });
        const montarInventario = (vinculos: any[]) => {
            const updateInventory = jest.fn().mockResolvedValue({ pending: 2 });
            const products = { estadoParaCambiarInventario: jest.fn().mockResolvedValue({ name: 'X', sku: 'S', price: 10, stock: 5, vinculos }) };
            return { updateInventory, servicios: { products, sync: { updateInventory } } };
        };
        const llamar = async (servicios: any, cambios: any[]) => {
            const { cliente, registro } = await conectar(['inventario.editar'], servicios);
            const r: any = await cliente.callTool({ name: 'cambiar_precio_y_stock', arguments: { cambios } });
            return { r, registro, datos: r.isError ? null : JSON.parse(texto(r)).resultados };
        };

        it('lo publicado queda pendiente: se pide SIEMPRE en revisión y se avisa de los precios propios', async () => {
            const { updateInventory, servicios } = montarInventario([vinculo(), vinculo({ marketplace: 'mercadolibre', precioPropio: 30 })]);
            const { datos, registro } = await llamar(servicios, [{ id: ID(1), price: 20 }]);
            expect(updateInventory).toHaveBeenCalledWith({ userId: 'u1', storeId: 's1' }, ID(1), { price: 20 }, { siempreRevision: true });
            expect(datos[0]).toMatchObject({ resultado: 'pendiente de aprobación', solicitudes: 2, canales: ['falabella', 'mercadolibre'] });
            expect(datos[0].aviso).toMatch(/mercadolibre \(30\)/);
            expect(registro.filas[0].resumen).toMatchObject({ productos: 1, cambios: [{ id: ID(1), price: 20 }] });
        });

        it('lo que no está en ningún canal se guarda', async () => {
            const { updateInventory, servicios } = montarInventario([vinculo({ estado: 'removed' })]);
            const { datos } = await llamar(servicios, [{ id: ID(1), stock: 0 }]);
            expect(updateInventory).toHaveBeenCalledWith(expect.anything(), ID(1), { stock: 0 }, { siempreRevision: true });
            expect(datos[0].resultado).toBe('aplicado');
        });

        it.each([
            ['publicándose', vinculo({ estado: 'pending' })],
            ['con error', vinculo({ estado: 'error' })],
            ['publicado desde otra tienda', vinculo({ deLaTienda: false })],
        ])('no toca un producto %s', async (_n, v) => {
            const { updateInventory, servicios } = montarInventario([v]);
            const { datos } = await llamar(servicios, [{ id: ID(1), price: 20 }]);
            expect(datos[0].resultado).toBe('no se hizo');
            expect(updateInventory).not.toHaveBeenCalled();
        });

        it('sin cambios no llama a nada y solo manda lo que cambia', async () => {
            const { updateInventory, servicios } = montarInventario([vinculo()]);
            const { datos } = await llamar(servicios, [{ id: ID(1), price: 10, stock: 5 }, { id: ID(2), price: 10, stock: 8 }]);
            expect(datos[0].resultado).toBe('sin cambios');
            expect(updateInventory).toHaveBeenCalledTimes(1);
            expect(updateInventory.mock.calls[0][2]).toEqual({ stock: 8 });
        });

        it.each([
            ['precio cero', [{ id: ID(1), price: 0 }]],
            ['stock negativo', [{ id: ID(1), stock: -1 }]],
            ['sin precio ni stock', [{ id: ID(1) }]],
            ['producto repetido', [{ id: ID(1), stock: 1 }, { id: ID(1), stock: 2 }]],
            ['más de 20', Array.from({ length: 21 }, (_, i) => ({ id: `3f2b1c9e-8a4d-4f6b-9c1e-2d3a4b5c6d${10 + i}`, stock: 1 }))],
        ])('rechaza %s', async (_n, cambios) => {
            const { updateInventory, servicios } = montarInventario([vinculo()]);
            const { r } = await llamar(servicios, cambios);
            expect(r.isError).toBe(true);
            expect(updateInventory).not.toHaveBeenCalled();
        });

        it('una clave de productos no puede cambiar precios', async () => {
            const { updateInventory, servicios } = montarInventario([vinculo()]);
            const { cliente } = await conectar(['productos.editar'], servicios);
            const r: any = await cliente.callTool({ name: 'cambiar_precio_y_stock', arguments: { cambios: [{ id: ID(1), price: 1 }] } });
            expect(r.isError).toBe(true);
            expect(updateInventory).not.toHaveBeenCalled();
        });
    });

    describe('descuentos', () => {
        const ID = '3f2b1c9e-8a4d-4f6b-9c1e-2d3a4b5c6d70';
        const HASTA = '2099-12-31';
        const vinculo = (extra: any = {}) => ({ marketplace: 'falabella', estado: 'published', deLaTienda: true, precioPropio: null, ...extra });
        const llamar = async (vinculos: any[], cambio: any, respuesta: any = { pending: 1, message: 'En revisión.' }, salePrice: number | null = null) => {
            const setPromo = jest.fn().mockResolvedValue(respuesta);
            const products = { estadoParaCambiarInventario: jest.fn().mockResolvedValue({ name: 'X', sku: 'S', price: 200, salePrice, stock: 5, vinculos }) };
            const { cliente } = await conectar(['inventario.editar'], { products, sync: { setPromo } });
            const r: any = await cliente.callTool({ name: 'cambiar_descuento', arguments: { cambios: [{ id: ID, ...cambio }] } });
            return { r, setPromo, dato: r.isError ? null : JSON.parse(texto(r)).resultados[0] };
        };

        it('lo publicado queda pendiente: se pide SIEMPRE en revisión', async () => {
            const { setPromo, dato } = await llamar([vinculo()], { porcentaje: 10, desde: '2099-12-01', hasta: HASTA });
            expect(setPromo).toHaveBeenCalledWith({ userId: 'u1', storeId: 's1' }, ID, { salePrice: 180, saleStartDate: '2099-12-01', saleEndDate: HASTA }, { siempreRevision: true });
            expect(dato).toMatchObject({ resultado: 'pendiente de aprobación', solicitudes: 1, canales: ['falabella'] });
        });

        it('lo que no está en ningún canal se guarda', async () => {
            const { dato } = await llamar([], { precioConDescuento: 150, hasta: HASTA }, { message: 'Guardado.' });
            expect(dato).toMatchObject({ resultado: 'aplicado', pedido: { salePrice: 150, porcentaje: 25 } });
        });

        it('avisa de que Falabella no deja quitarlo y de los límites de Mercado Libre', async () => {
            const quitar = await llamar([vinculo()], { quitar: true });
            expect(quitar.setPromo).toHaveBeenCalledWith(expect.anything(), ID, { salePrice: null, saleStartDate: null, saleEndDate: null }, { siempreRevision: true });
            expect(quitar.dato.aviso).toMatch(/Seller Center/);
            const poco = await llamar([vinculo({ marketplace: 'mercadolibre' })], { porcentaje: 2, hasta: HASTA });
            expect(poco.dato.aviso).toMatch(/entre 5 % y 80 %/);
        });

        it('si ningún canal creó la solicitud, no dice que quedó pendiente', async () => {
            const { dato } = await llamar([vinculo({ marketplace: 'ripley' })], { porcentaje: 10, hasta: HASTA }, { pending: 0, message: 'Ripley no recibió el descuento.' });
            expect(dato).toMatchObject({ resultado: 'no se hizo', detalle: 'Ripley no recibió el descuento.' });
        });

        it.each([
            ['publicándose', [vinculo({ estado: 'pending' })], { porcentaje: 10, hasta: HASTA }, /publicando/],
            ['en un canal sin descuentos', [vinculo({ marketplace: 'shopify' })], { porcentaje: 10, hasta: HASTA }, /no puede mandar descuentos/],
            ['sin fecha de fin', [vinculo()], { porcentaje: 10 }, /fecha de fin/],
            ['con un precio mayor que el regular', [vinculo()], { precioConDescuento: 250, hasta: HASTA }, /menor que el precio regular/],
        ])('no toca un producto %s', async (_n, vinculos, cambio, motivo) => {
            const { setPromo, dato } = await llamar(vinculos, cambio);
            expect(dato.resultado).toBe('no se hizo');
            expect(dato.detalle).toMatch(motivo);
            expect(setPromo).not.toHaveBeenCalled();
        });

        it.each([
            ['sin decir qué hacer', {}],
            ['con precio y porcentaje a la vez', { precioConDescuento: 100, porcentaje: 10, hasta: HASTA }],
            ['con 100 % de descuento', { porcentaje: 100, hasta: HASTA }],
        ])('rechaza un cambio %s', async (_n, cambio) => {
            const { r, setPromo } = await llamar([vinculo()], cambio);
            expect(r.isError).toBe(true);
            expect(setPromo).not.toHaveBeenCalled();
        });
    });

    describe('pausar, reanudar y vista previa', () => {
        const ID = '3f2b1c9e-8a4d-4f6b-9c1e-2d3a4b5c6d70';
        const montar = (respuesta: any) => {
            const ejecutarPorCanal = typeof respuesta === 'function' ? jest.fn(respuesta) : jest.fn().mockResolvedValue(respuesta);
            const products = { estadoParaCambiarInventario: jest.fn().mockResolvedValue({ name: 'X', sku: 'S', vinculos: [] }) };
            return { ejecutarPorCanal, servicios: { products, canales: { ejecutarPorCanal } } };
        };
        const llamar = async (nombre: string, servicios: any, args: any, permisos = ['canales.publicar']) => {
            const { cliente, registro } = await conectar(permisos, servicios);
            const r: any = await cliente.callTool({ name: nombre, arguments: args });
            return { r, registro, datos: r.isError ? null : JSON.parse(texto(r)) };
        };
        const ok = (marketplace: string, account = 'Cuenta') => ({ linkId: 'l', marketplace, connectionId: 'c', account, ok: true, message: 'ok' });

        it('pausa con el permiso de canales, al momento, y deja registro', async () => {
            const { ejecutarPorCanal, servicios } = montar({ results: [ok('falabella'), ok('mercadolibre')], message: 'Pausado en Falabella, Mercado Libre.' });
            const { datos, registro } = await llamar('pausar_publicaciones', servicios, { ids: [ID], canal: 'falabella', todasLasVariantes: true });
            expect(ejecutarPorCanal).toHaveBeenCalledWith({ userId: 'u1', storeId: 's1' }, ID, 'pause', { marketplace: 'falabella', grupo: true });
            expect(datos.resultados[0]).toMatchObject({ resultado: 'hecho', sku: 'S', canales: [{ canal: 'falabella', hechas: 1 }, { canal: 'mercadolibre', hechas: 1 }] });
            expect(registro.filas[0].resumen).toMatchObject({ accion: 'pause', productos: 1, ids: [ID], canal: 'falabella' });
        });

        it('reanudar usa la acción contraria y resume muchas variantes en una fila por cuenta', async () => {
            const muchas = Array.from({ length: 30 }, () => ok('falabella'));
            const { ejecutarPorCanal, servicios } = montar({ results: muchas, message: 'Reanudado.' });
            const { datos } = await llamar('reanudar_publicaciones', servicios, { ids: [ID] });
            expect(ejecutarPorCanal.mock.calls[0][2]).toBe('resume');
            expect(datos.resultados[0].canales).toEqual([{ canal: 'falabella', cuenta: 'Cuenta', hechas: 30, fallos: 0 }]);
        });

        it('si un canal falla lo dice, y lo que no se pudo no cuenta como hecho', async () => {
            const { servicios } = montar({ results: [ok('falabella'), { ...ok('ripley'), ok: false, message: 'Ripley no responde' }], message: 'Pausado en 1 de 2 canales.' });
            const { datos } = await llamar('pausar_publicaciones', servicios, { ids: [ID] });
            expect(datos.resultados[0]).toMatchObject({ resultado: 'parcial' });
            expect(datos.resultados[0].canales.find((c: any) => c.canal === 'ripley')).toMatchObject({ fallos: 1, mensaje: 'Ripley no responde' });
        });

        it('un producto que no admite la acción no frena a los demás', async () => {
            const OTRO = '3f2b1c9e-8a4d-4f6b-9c1e-2d3a4b5c6d71';
            const { BadRequestException } = jest.requireActual('@nestjs/common');
            const { servicios } = montar(async (_s: any, id: string) => {
                if (id === ID) throw new BadRequestException('Ninguna publicación activa de este producto se puede pausar.');
                return { results: [ok('falabella')], message: 'Pausado.' };
            });
            const { datos } = await llamar('pausar_publicaciones', servicios, { ids: [ID, OTRO] });
            expect(datos.resultados.map((x: any) => x.resultado)).toEqual(['no se hizo', 'hecho']);
        });

        it.each([
            ['sin ids', { ids: [] }],
            ['más de 20', { ids: Array.from({ length: 21 }, (_, i) => `3f2b1c9e-8a4d-4f6b-9c1e-2d3a4b5c6d${10 + i}`) }],
            ['un canal que no existe', { ids: [ID], canal: 'amazon' }],
            ['un producto repetido', { ids: [ID, ID] }],
        ])('rechaza pausar %s', async (_n, args) => {
            const { ejecutarPorCanal, servicios } = montar({ results: [], message: '' });
            const { r } = await llamar('pausar_publicaciones', servicios, args);
            expect(r.isError).toBe(true);
            expect(ejecutarPorCanal).not.toHaveBeenCalled();
        });

        it('una clave sin el permiso no las ve ni las puede llamar; y ninguna herramienta publica', async () => {
            const { ejecutarPorCanal, servicios } = montar({ results: [ok('falabella')], message: '' });
            const { r } = await llamar('pausar_publicaciones', servicios, { ids: [ID] }, ['inventario.editar', 'canales.ver']);
            expect(r.isError).toBe(true);
            expect(ejecutarPorCanal).not.toHaveBeenCalled();
            const nombres = [...HERRAMIENTAS_DE_ESCRITURA, ...HERRAMIENTAS_DE_CANALES].map((h) => h.name);
            expect(nombres.filter((n) => /^publicar|quitar|eliminar|borrar|aprobar/.test(n))).toEqual([]);
        });

        describe('pedir publicación', () => {
            const cuentas = [
                { id: 'c1', marketplace: 'falabella', canal: 'Falabella', cuenta: 'Mi cuenta', soportada: true, motivoNoDisponible: null },
                { id: 'c2', marketplace: 'ripley', canal: 'Ripley', cuenta: 'Rip', soportada: false, motivoNoDisponible: 'La publicación en Ripley está apagada en el servidor.' },
            ];
            const fila = (productId: string, estado: string, extra: any = {}) => ({ productId, etiqueta: `P ${productId.slice(-1)}`, variantes: 1, cuentas: { c1: { estado, enProceso: 0, incompletas: [], ...extra } } });
            const montarPedido = (productos: any[], cuentasDeVista = cuentas) => {
                const vista = jest.fn().mockResolvedValue({ cuentas: cuentasDeVista, productos, maximo: 25 });
                const createPublishRequest = jest.fn().mockResolvedValue({});
                return { vista, createPublishRequest, servicios: { publicacion: { vista }, changes: { createPublishRequest } } };
            };
            const pedir = async (servicios: any, args: any) => llamar('pedir_publicacion', servicios, args);

            it('crea una solicitud por cada producto listo y NO publica; lo demás se cuenta con su motivo', async () => {
                const B = '3f2b1c9e-8a4d-4f6b-9c1e-2d3a4b5c6d71'; const C = '3f2b1c9e-8a4d-4f6b-9c1e-2d3a4b5c6d72'; const D = '3f2b1c9e-8a4d-4f6b-9c1e-2d3a4b5c6d73';
                const m = montarPedido([fila(ID, 'listo'), fila(B, 'nada'), fila(C, 'incompleto', { incompletas: [{ sku: 'S9', motivos: ['sin fotos'] }] }), fila(D, 'nada', { enProceso: 1 })]);
                const { datos, registro } = await pedir(m.servicios, { ids: [ID, B, C, D], canal: 'falabella' });
                expect(m.createPublishRequest).toHaveBeenCalledTimes(1);
                expect(m.createPublishRequest).toHaveBeenCalledWith({ userId: 'u1', storeId: 's1' }, ID, { marketplace: 'falabella', connectionId: 'c1' });
                expect(datos.resultados.map((x: any) => x.resultado)).toEqual(['pedida', 'no se hizo', 'no se hizo', 'no se hizo']);
                expect(datos.resultados[0].detalle).toMatch(/NO se publicó/);
                expect(datos.resultados[2].falta).toEqual(['S9: sin fotos']);
                expect(datos.resultados[3].detalle).toMatch(/Ya se está publicando/);
                expect(registro.filas[0].resumen).toMatchObject({ productos: 4, canal: 'falabella' });
            });

            it.each([
                ['un canal sin cuenta conectada', { ids: [ID], canal: 'mercadolibre' }, /no tiene una cuenta de mercadolibre/],
                ['una cuenta que no se llama así', { ids: [ID], canal: 'falabella', cuenta: 'Otra' }, /llamada «Otra»/],
                ['un canal apagado en el servidor', { ids: [ID], canal: 'ripley' }, /apagada en el servidor/],
            ])('no pide nada con %s', async (_n, args, motivo) => {
                const m = montarPedido([fila(ID, 'listo')]);
                const { r } = await pedir(m.servicios, args);
                expect(r.isError).toBe(true);
                expect(texto(r)).toMatch(motivo);
                expect(m.createPublishRequest).not.toHaveBeenCalled();
            });

            it('con varias cuentas del canal obliga a elegir una', async () => {
                const dos = [cuentas[0], { ...cuentas[0], id: 'c3', cuenta: 'Segunda' }];
                const m = montarPedido([{ ...fila(ID, 'listo'), cuentas: { c1: { estado: 'listo', enProceso: 0, incompletas: [] }, c3: { estado: 'listo', enProceso: 0, incompletas: [] } } }], dos);
                const { r } = await pedir(m.servicios, { ids: [ID], canal: 'falabella' });
                expect(texto(r)).toMatch(/Mi cuenta, Segunda/);
                const ok = await pedir(m.servicios, { ids: [ID], canal: 'falabella', cuenta: 'segunda' });
                expect(m.createPublishRequest).toHaveBeenCalledWith(expect.anything(), ID, { marketplace: 'falabella', connectionId: 'c3' });
                expect(ok.datos.resultados[0].resultado).toBe('pedida');
            });

            it('una clave sin canales.publicar no la ve', async () => {
                const m = montarPedido([fila(ID, 'listo')]);
                const { r } = await llamar('pedir_publicacion', m.servicios, { ids: [ID], canal: 'falabella' }, ['inventario.editar']);
                expect(r.isError).toBe(true);
                expect(m.createPublishRequest).not.toHaveBeenCalled();
            });
        });

        it('la vista previa solo lee y resume por cuenta lo que falta', async () => {
            const vista = jest.fn().mockResolvedValue({
                cuentas: [{ id: 'c1', marketplace: 'falabella', canal: 'Falabella', cuenta: 'Mi cuenta', soportada: true, motivoNoDisponible: null, faltan: 1, listos: 0 }],
                productos: [{ productId: ID, etiqueta: 'Mochila', variantes: 1, cuentas: { c1: { estado: 'incompleto', enProceso: 0, incompletas: [{ sku: 'S1', motivos: ['sin fotos'] }] } } }],
                maximo: 25,
            });
            const { datos } = await llamar('vista_previa_de_publicacion', { publicacion: { vista } }, { ids: [ID] });
            expect(vista).toHaveBeenCalledWith({ userId: 'u1', storeId: 's1' }, [ID]);
            expect(datos.productos[0].cuentas[0]).toMatchObject({ canal: 'Falabella', estado: 'incompleto', falta: ['S1: sin fotos'] });
        });
    });

    it('crear con variantes no usa la IA y no acepta enlaces internos', async () => {
        const crear = jest.fn();
        const uploadImages = jest.fn();
        const { cliente } = await conectar(['productos.editar'], { products: {}, groups: { crear }, upload: { uploadImages } });
        const r = await cliente.callTool({
            name: 'crear_producto_con_variantes',
            arguments: { name: 'Polo', description: 'Algodón', axes: [{ name: 'Color', values: ['Rojo'] }], variants: [{ values: { Color: 'Rojo' }, images: ['https://127.0.0.1/a.jpg'] }] },
        });
        expect(texto(r)).toMatch(/enlaces https públicos/);
        expect(crear).not.toHaveBeenCalled();
        expect(uploadImages).not.toHaveBeenCalled();
    });
});
