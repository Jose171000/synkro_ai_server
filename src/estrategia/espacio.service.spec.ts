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

describe('correo al escribir en el tablón', () => {
    const esperar = () => new Promise((r) => setImmediate(r));

    function conCorreo(agencia: boolean) {
        const enviados: any[] = [];
        const mensajes: any = { findOne: async () => null, create: (x: any) => x, save: async (x: any) => ({ ...x, id: 'nuevo' }) };
        const proyectos: any = { findOne: async () => ({ id: P, name: 'Catálogo' }) };
        const stores: any = { findOne: async () => ({ id: 's1', name: 'Casa Norte' }) };
        const estrategia: any = { exigirGestionada: async () => undefined, esAgencia: async () => agencia };
        const miembros: any = {
            find: async () => [
                { role: 'owner', customRole: null, user: { id: 'cliente1', role: 'user', isActive: true, email: 'Jose@casa.pe' } },
                { role: 'viewer', customRole: null, user: { id: 'cliente2', role: 'user', isActive: true, email: 'ana@casa.pe' } },
                { role: 'owner', customRole: null, user: { id: 'agente', role: 'user', isActive: true, email: 'marta@synkro.pe' } },
                { role: 'owner', customRole: null, user: { id: 'baja', role: 'user', isActive: false, email: 'baja@casa.pe' } },
            ],
        };
        const asignaciones: any = { find: async () => [{ user: { id: 'agente' } }] };
        const usuarios: any = { findOne: async ({ where }: any) => ({ id: where.id, name: 'Quien', lastName: 'Escribe', email: where.id === 'cliente1' ? 'jose@casa.pe' : 'marta@synkro.pe' }) };
        const solicitudes: any = { destinatarios: async (_s: string, sin?: string) => ['equipo@synkro.pe', 'marta@synkro.pe'].filter((c) => c !== sin) };
        const mail: any = { sendAvisoDeEstrategia: async (correo: string, datos: any) => { enviados.push({ correo, datos }); } };
        return { servicio: new EspacioService(mensajes, {} as any, proyectos, stores, estrategia, miembros, asignaciones, usuarios, solicitudes, mail), enviados };
    }

    it('si escribe el equipo, avisa a las personas del cliente (no a la agencia, ni a quien está dado de baja)', async () => {
        const { servicio, enviados } = conCorreo(true);
        await servicio.escribir('agente', 's1', P, { title: 'Lote 2', body: 'Ya está listo para revisar' }, []);
        await esperar();
        expect(enviados.map((e) => e.correo).sort()).toEqual(['ana@casa.pe', 'jose@casa.pe']);
        expect(enviados[0].datos).toMatchObject({ heading: 'Nuevo mensaje', subject: expect.stringContaining('Lote 2'), lines: ['Ya está listo para revisar'] });
    });

    it('si escribe el cliente, avisa al equipo de Synkro y no a quien escribió', async () => {
        const { servicio, enviados } = conCorreo(false);
        await servicio.escribir('cliente1', 's1', P, { title: 'Duda', body: '¿Cuándo?' }, ['solicitudes.crear']);
        await esperar();
        expect(enviados.map((e) => e.correo).sort()).toEqual(['equipo@synkro.pe', 'marta@synkro.pe']);
    });

    it('un error al enviar el correo no deshace el mensaje', async () => {
        const { servicio } = conCorreo(true);
        (servicio as any).mail = { sendAvisoDeEstrategia: async () => { throw new Error('sin red'); } };
        await expect(servicio.escribir('agente', 's1', P, { title: 'Hola', body: 'x' }, [])).resolves.toEqual({ id: 'nuevo' });
        await esperar();
    });
});

describe('subir y descargar archivos', () => {
    function conArchivos(opciones: { agencia?: boolean; archivosActuales?: number } = {}) {
        const guardados: any[] = [];
        const documentos: any = {
            count: async ({ where }: any) => (where.mimeType ? (opciones.archivosActuales ?? 0) : opciones.archivosActuales ?? 0),
            create: (x: any) => x,
            save: async (x: any) => { guardados.push(x); return { ...x, id: 'doc1' }; },
            createQueryBuilder: () => {
                const qb: any = { addSelect: () => qb, where: () => qb, getOne: async () => ({ id: 'doc1', fileName: 'Guía.pdf', mimeType: 'application/pdf', content: Buffer.from('%PDF-1') }) };
                return qb;
            },
        };
        const proyectos: any = { findOne: async ({ where }: any) => (where.id === P ? { id: P } : null) };
        const estrategia: any = { exigirGestionada: async () => undefined, esAgencia: async () => opciones.agencia ?? false };
        return { servicio: new EspacioService({} as any, documentos, proyectos, {} as any, estrategia), guardados };
    }
    const pdf = { buffer: Buffer.from('%PDF-1.4 hola'), originalname: 'Guía de atributos.pdf' };

    it('guarda el archivo con su tipo y tamaño, sin enlace', async () => {
        const { servicio, guardados } = conArchivos({ agencia: true });
        await servicio.subirArchivo('u1', 's1', P, pdf, undefined, []);
        expect(guardados[0]).toMatchObject({ title: 'Guía de atributos.pdf', url: null, fileName: 'Guía de atributos.pdf', mimeType: 'application/pdf', size: pdf.buffer.length, side: 'synkro' });
        expect(Buffer.isBuffer(guardados[0].content)).toBe(true);
    });

    it('el cliente necesita el permiso; sin archivo, con archivo falso o con demasiados, no se guarda', async () => {
        await expect(conArchivos().servicio.subirArchivo('u1', 's1', P, pdf, undefined, ['estrategia.ver'])).rejects.toThrow('no puede escribir');
        await expect(conArchivos().servicio.subirArchivo('u1', 's1', P, undefined, undefined, ['solicitudes.crear'])).rejects.toThrow('Elige un archivo');
        await expect(conArchivos({ agencia: true }).servicio.subirArchivo('u1', 's1', P, { buffer: Buffer.from('hola'), originalname: 'falso.pdf' }, undefined, [])).rejects.toThrow('no parece ser un PDF');
        await expect(conArchivos({ agencia: true, archivosActuales: 25 }).servicio.subirArchivo('u1', 's1', P, pdf, undefined, [])).rejects.toThrow('hasta');
    });

    it('descarga el archivo con su nombre y tipo; un proyecto ajeno no', async () => {
        const { servicio } = conArchivos();
        await expect(servicio.descargar('s1', P, '77777777-7777-4777-8777-777777777777')).resolves.toMatchObject({ nombre: 'Guía.pdf', tipo: 'application/pdf' });
        await expect(servicio.descargar('s1', '99999999-9999-4999-8999-999999999999', '77777777-7777-4777-8777-777777777777')).rejects.toThrow('Proyecto no encontrado');
        await expect(servicio.descargar('s1', P, 'xx')).rejects.toThrow('Archivo no encontrado');
    });
});

describe('colina del proyecto', () => {
    function conColina(agencia: boolean) {
        const guardados: any[] = [];
        let borrados = 0;
        const colina: any = {
            find: async () => [{ id: 'h1', label: 'Catálogo', position: 70 }],
            delete: async () => { borrados += 1; },
            create: (x: any) => x,
            save: async (x: any) => { guardados.push(...x); return x; },
        };
        const proyectos: any = { findOne: async ({ where }: any) => (where.id === P ? { id: P } : null) };
        const estrategia: any = { exigirGestionada: async () => undefined, esAgencia: async () => agencia };
        const documentos: any = { find: async () => [] };
        const mensajes: any = { find: async () => [] };
        const servicio = new EspacioService(mensajes, documentos, proyectos, {} as any, estrategia, undefined, undefined, undefined, undefined, undefined, colina);
        return { servicio, guardados, borrados: () => borrados };
    }

    it('la agencia reemplaza los puntos; el cliente no', async () => {
        const agencia = conColina(true);
        await expect(agencia.servicio.guardarColina('u1', 's1', P, [{ label: 'Catálogo', position: 70 }, { label: 'Canales', position: 20 }])).resolves.toEqual({ puntos: 2 });
        expect(agencia.borrados()).toBe(1);
        expect(agencia.guardados).toMatchObject([{ label: 'Catálogo', position: 70, sort: 0 }, { label: 'Canales', position: 20, sort: 1 }]);
        await expect(conColina(false).servicio.guardarColina('u1', 's1', P, [{ label: 'X', position: 1 }])).rejects.toThrow('Solo el equipo');
    });

    it('quien ve el proyecto recibe los puntos', async () => {
        const v = await conColina(false).servicio.ver('u1', 's1', P);
        expect(v.colina).toEqual([{ id: 'h1', label: 'Catálogo', position: 70 }]);
    });
});
