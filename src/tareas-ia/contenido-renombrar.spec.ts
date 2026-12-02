import { TareasIaService } from './tareas-ia.service';

const TAREA = '44444444-4444-4444-8444-444444444444';
const PERMISOS = ['productos.editar', 'cambios.aprobar'];

function armar(accion: 'renombrar' | 'contenido', extra: { items?: any[]; params?: any; estado?: string; nombreActual?: string; vinculado?: boolean; lote?: any; falloAlIniciar?: boolean; usadosHoy?: any[]; decididaHace?: number } = {}) {
    let tarea: any = {
        id: TAREA, action: accion, status: extra.estado ?? 'propuesta', instruction: 'x', summary: '', params: extra.params ?? {}, selector: {},
        createdBy: { id: 'u1' }, decidedBy: extra.estado === 'aplicando' ? { id: 'u1' } : null, decidedAt: extra.decididaHace !== undefined ? new Date(Date.now() - extra.decididaHace) : null, createdAt: new Date(),
        items: extra.items ?? [{ productId: 'p1', sku: 'A1', name: 'Sandalia Brisa', antes: 'Sandalia Brisa', despues: 'Sandalia Brisa Verano', destino: 'inmediato', antesNombre: 'Sandalia Brisa', nuevoNombre: 'Sandalia Brisa Verano' }],
        result: null, undoResult: null,
    };
    const llamadas: any[] = [];
    let nombre = extra.nombreActual ?? 'Sandalia Brisa';
    const tareas: any = {
        findOne: async () => ({ ...tarea }),
        find: async (o: any) => (o?.where?.action === 'contenido' && o?.select ? (extra.usadosHoy ?? []) : [{ ...tarea }]),
        count: async () => 0,
        update: async (_d: any, cambios: any) => { tarea = { ...tarea, ...cambios }; return { affected: 1 }; },
    };
    const acciones: any = {
        ficha: async () => ({ id: 'p1', sku: 'A1', name: nombre, price: 100, salePrice: null, stock: 5, vinculos: [] }),
        renombrar: async (_a: any, id: string, nuevo: string) => { llamadas.push({ renombrar: [id, nuevo] }); nombre = nuevo; return { resultado: 'aplicado', detalle: 'Nombre cambiado.' }; },
        sinPublicar: async () => ({ name: 'x', groupId: null, vinculado: extra.vinculado ?? false }),
        iniciarContenido: async (_a: any, ids: string[]) => { llamadas.push({ iniciar: ids }); if (extra.falloAlIniciar) throw new Error('Ya hay una regeneración con IA en curso'); return { id: 'lote1', items: [{ productId: 'p1', sku: 'A1', etiqueta: 'Sandalia Brisa' }] }; },
        estadoDeContenido: async () => extra.lote,
    };
    const servicio = new TareasIaService(tareas, {} as any, {} as any, {} as any, {} as any, {} as any, acciones);
    return { servicio, llamadas, estado: () => tarea, ponerNombre: (n: string) => { nombre = n; } };
}

describe('renombrar: aplicar y deshacer', () => {
    it('aplica el nombre de la vista previa, pide el permiso de editar productos', async () => {
        const base = armar('renombrar');
        await base.servicio.aplicar('u1', 's1', TAREA, PERMISOS);
        expect(base.llamadas).toEqual([{ renombrar: ['p1', 'Sandalia Brisa Verano'] }]);
        expect(base.estado()).toMatchObject({ status: 'aplicada', result: [{ resultado: 'aplicado' }] });
        await expect(armar('renombrar').servicio.aplicar('u1', 's1', TAREA, ['inventario.editar', 'cambios.aprobar'])).rejects.toThrow('Para aplicar');
    });

    it('si el nombre cambió desde la vista previa, no lo pisa', async () => {
        const base = armar('renombrar', { nombreActual: 'Otro nombre' });
        await base.servicio.aplicar('u1', 's1', TAREA, PERMISOS);
        expect(base.llamadas).toEqual([]);
        expect(base.estado().result[0]).toMatchObject({ resultado: 'no se hizo', detalle: expect.stringContaining('nombre cambió') });
    });

    it('deshacer vuelve al nombre de antes, salvo que alguien ya lo haya vuelto a cambiar', async () => {
        const base = armar('renombrar');
        await base.servicio.aplicar('u1', 's1', TAREA, PERMISOS);
        base.llamadas.length = 0;
        await base.servicio.deshacer('u1', 's1', TAREA, PERMISOS);
        expect(base.llamadas).toEqual([{ renombrar: ['p1', 'Sandalia Brisa'] }]);
        expect(base.estado().undoResult[0]).toMatchObject({ resultado: 'deshecho' });

        const otro = armar('renombrar');
        await otro.servicio.aplicar('u1', 's1', TAREA, PERMISOS);
        otro.ponerNombre('Un tercer nombre');
        otro.llamadas.length = 0;
        await otro.servicio.deshacer('u1', 's1', TAREA, PERMISOS);
        expect(otro.llamadas).toEqual([]);
        expect(otro.estado().undoResult[0]).toMatchObject({ resultado: 'revisar', detalle: expect.stringContaining('Un tercer nombre') });
    });
});

describe('completar con IA: aplicar en segundo plano', () => {
    const items = [{ productId: 'p1', sku: 'A1', name: 'Sandalia', antes: '', despues: '', destino: 'inmediato' }, { productId: 'p2', sku: 'A2', name: 'Bota', antes: '', despues: '', destino: 'inmediato' }];

    it('lanza la tanda con los productos sin publicar y la tarea queda «aplicando» con el id de la tanda', async () => {
        const base = armar('contenido', { items });
        const v: any = await base.servicio.aplicar('u1', 's1', TAREA, PERMISOS);
        expect(base.llamadas).toEqual([{ iniciar: ['p1', 'p2'] }]);
        expect(v.status).toBe('aplicando');
        expect(base.estado().params).toMatchObject({ loteId: 'lote1' });
        expect(base.estado().result[0]).toMatchObject({ resultado: 'en curso' });
    });

    it('los que ya están en un canal no se mandan a la IA', async () => {
        const base = armar('contenido', { items, vinculado: true });
        await base.servicio.aplicar('u1', 's1', TAREA, PERMISOS);
        expect(base.llamadas).toEqual([]);
        expect(base.estado()).toMatchObject({ status: 'aplicada' });
        expect(base.estado().result.map((r: any) => r.resultado)).toEqual(['no se hizo', 'no se hizo']);
    });

    it('si la tanda no arranca, la tarea vuelve a como estaba y se dice por qué', async () => {
        const base = armar('contenido', { items, falloAlIniciar: true });
        await expect(base.servicio.aplicar('u1', 's1', TAREA, PERMISOS)).rejects.toThrow('en curso');
        expect(base.estado()).toMatchObject({ status: 'propuesta', decidedBy: null });
    });

    it('respeta el tope diario de IA de la tienda', async () => {
        const gastado = [{ items: Array.from({ length: 49 }, () => ({ destino: 'inmediato' })) }];
        await expect(armar('contenido', { items, usadosHoy: gastado }).servicio.aplicar('u1', 's1', TAREA, PERMISOS)).rejects.toThrow('tope es 50');
        await expect(armar('contenido', { items, usadosHoy: [{ items: [{ destino: 'inmediato' }] }] }).servicio.aplicar('u1', 's1', TAREA, PERMISOS)).resolves.toBeDefined();
    });

    it('al mirar la lista sigue el avance, y al terminar queda «aplicada» con el resultado de cada producto', async () => {
        const enMarcha = armar('contenido', { estado: 'aplicando', params: { loteId: 'lote1' }, items, lote: { terminado: false, items: [{ productId: 'p1', sku: 'A1', estado: 'listo', mensaje: null, etiqueta: 'Sandalia' }, { productId: 'p2', sku: 'A2', estado: 'generando', mensaje: null, etiqueta: 'Bota' }] } });
        const a: any = await enMarcha.servicio.listar('s1');
        expect(a[0].status).toBe('aplicando');
        expect(a[0].result.map((r: any) => r.resultado)).toEqual(['hecho', 'en curso']);

        const terminada = armar('contenido', { estado: 'aplicando', params: { loteId: 'lote1' }, items, lote: { terminado: true, items: [{ productId: 'p1', sku: 'A1', estado: 'listo', mensaje: null, etiqueta: 'Sandalia' }, { productId: 'p2', sku: 'A2', estado: 'error', mensaje: 'La IA no respondió', etiqueta: 'Bota' }] } });
        const b: any = await terminada.servicio.listar('s1');
        expect(b[0].status).toBe('aplicada');
        expect(b[0].result).toMatchObject([{ resultado: 'hecho' }, { resultado: 'no se hizo', detalle: 'La IA no respondió' }]);
    });

    it('una tarea que quedó «aplicando» sin tanda (el servidor se reinició) se cierra pasados unos minutos', async () => {
        const fresca = armar('contenido', { estado: 'aplicando', items, decididaHace: 60_000 });
        expect(((await fresca.servicio.listar('s1')) as any)[0].status).toBe('aplicando');
        const vieja = armar('contenido', { estado: 'aplicando', items, decididaHace: 15 * 60_000 });
        const r: any = await vieja.servicio.listar('s1');
        expect(r[0].status).toBe('aplicada');
        expect(r[0].result[0]).toMatchObject({ resultado: 'no se hizo', detalle: expect.stringContaining('interrumpió') });
    });

    it('no se deshace', async () => {
        await expect(armar('contenido', { estado: 'aplicada', items }).servicio.deshacer('u1', 's1', TAREA, PERMISOS)).rejects.toThrow('no se deshace');
    });
});
