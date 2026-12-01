import { EspacioService } from './espacio.service';

const P = '11111111-1111-4111-8111-111111111111';
const M = '22222222-2222-4222-8222-222222222222';
const R = '33333333-3333-4333-8333-333333333333';

function armar(opciones: { agencia?: boolean; gestionada?: boolean; mensajes?: any[] } = {}) {
    const guardados: any[] = [];
    const borrados: string[] = [];
    const mensajes: any = {
        find: async () => [],
        findOne: async ({ where }: any) => (opciones.mensajes ?? []).find((m) => m.id === where.id) ?? null,
        create: (x: any) => x,
        save: async (x: any) => { guardados.push(x); return { ...x, id: 'nuevo' }; },
        delete: async ({ id }: any) => { borrados.push(id); },
    };
    const documentos: any = { find: async () => [], count: async () => 0, create: (x: any) => x, save: async (x: any) => { guardados.push(x); return { ...x, id: 'doc' }; }, findOne: async () => null, delete: async () => undefined };
    const proyectos: any = { findOne: async ({ where }: any) => (where.id === P ? { id: P } : null) };
    const estrategia: any = {
        exigirGestionada: async () => { if (opciones.gestionada === false) throw new Error('sin gestión'); },
        esAgencia: async () => opciones.agencia ?? false,
    };
    return { servicio: new EspacioService(mensajes, documentos, proyectos, {} as any, estrategia), guardados, borrados };
}

describe('espacio del proyecto', () => {
    it('el cliente con permiso escribe de su lado; sin permiso no escribe', async () => {
        const { servicio, guardados } = armar();
        await servicio.escribir('u1', 's1', P, { title: 'Hola', body: ' ¿Cuándo vemos el lote 2? ' }, ['solicitudes.crear']);
        expect(guardados[0]).toMatchObject({ side: 'cliente', title: 'Hola', body: '¿Cuándo vemos el lote 2?', parent: null });
        await expect(servicio.escribir('u1', 's1', P, { title: 'Hola', body: 'x' }, ['estrategia.ver'])).rejects.toThrow('no puede escribir');
        await expect(servicio.agregarDocumento('u1', 's1', P, { title: 'Guía', url: 'https://x.pe' }, undefined)).rejects.toThrow('no puede escribir');
    });

    it('la agencia escribe de su lado aunque no tenga el permiso', async () => {
        const { servicio, guardados } = armar({ agencia: true });
        await servicio.escribir('u1', 's1', P, { title: 'Arranque', body: 'Hola' }, []);
        expect(guardados[0].side).toBe('synkro');
    });

    it('un mensaje inicial necesita título y texto; una respuesta no lleva título', async () => {
        const { servicio, guardados } = armar({ agencia: true, mensajes: [{ id: M, parent: null }, { id: R, parent: { id: M } }] });
        await expect(servicio.escribir('u1', 's1', P, { body: 'sin título' }, [])).rejects.toThrow('título');
        await expect(servicio.escribir('u1', 's1', P, { title: 'T', body: '   ' }, [])).rejects.toThrow('Escribe el mensaje');
        await servicio.escribir('u1', 's1', P, { title: 'ignorado', body: 'respuesta', parentId: M }, []);
        expect(guardados[0]).toMatchObject({ title: null, parent: { id: M } });
        await expect(servicio.escribir('u1', 's1', P, { body: 'a la respuesta', parentId: R }, [])).rejects.toThrow('mensaje inicial');
        await expect(servicio.escribir('u1', 's1', P, { body: 'x', parentId: 'no-es-uuid' }, [])).rejects.toThrow('no está en este proyecto');
    });

    it('un proyecto de otra tienda o una tienda sin gestión no se abre', async () => {
        const { servicio } = armar({ agencia: true });
        await expect(servicio.ver('u1', 's1', '99999999-9999-4999-8999-999999999999')).rejects.toThrow('Proyecto no encontrado');
        await expect(servicio.ver('u1', 's1', 'xx')).rejects.toThrow('Proyecto no encontrado');
        await expect(armar({ gestionada: false }).servicio.ver('u1', 's1', P)).rejects.toThrow('sin gestión');
    });

    it('solo borra el autor o la agencia', async () => {
        const mensajes = [{ id: M, author: { id: 'autor' } }];
        const otro = armar({ mensajes });
        await expect(otro.servicio.borrarMensaje('otro', 's1', P, M)).rejects.toThrow('Solo quien lo escribió');
        const autor = armar({ mensajes });
        await autor.servicio.borrarMensaje('autor', 's1', P, M);
        expect(autor.borrados).toEqual([M]);
        const agencia = armar({ mensajes, agencia: true });
        await agencia.servicio.borrarMensaje('otro', 's1', P, M);
        expect(agencia.borrados).toEqual([M]);
    });

    it('los documentos solo aceptan enlaces seguros y llevan nombre', async () => {
        const { servicio, guardados } = armar({ agencia: true });
        await expect(servicio.agregarDocumento('u1', 's1', P, { title: 'x', url: 'javascript:alert(1)' }, [])).rejects.toThrow('https');
        await expect(servicio.agregarDocumento('u1', 's1', P, { title: '  ', url: 'https://x.pe' }, [])).rejects.toThrow('nombre');
        await servicio.agregarDocumento('u1', 's1', P, { title: 'Guía de atributos', url: 'docs.google.com/d/1' }, []);
        expect(guardados[0]).toMatchObject({ title: 'Guía de atributos', url: 'https://docs.google.com/d/1', side: 'synkro' });
    });
});
