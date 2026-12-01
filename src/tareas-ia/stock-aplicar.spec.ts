import { TareasIaService } from './tareas-ia.service';

const TAREA = '44444444-4444-4444-8444-444444444444';
const PERMISOS = ['inventario.editar', 'cambios.aprobar'];

/** Una tarea de stock ya preparada, con los dos productos que usa el servicio. */
function armar(opciones: { stockActual?: number; resultadoInventario?: any; estado?: string } = {}) {
    let tarea: any = {
        id: TAREA, action: 'stock', status: opciones.estado ?? 'propuesta', instruction: 'Suma 10', summary: '', params: { stock: { tipo: 'sumar', valor: 10 } }, selector: {},
        createdBy: { id: 'u1' }, decidedBy: null, createdAt: new Date(),
        items: [{ productId: 'p1', sku: 'A1', name: 'Sandalia', antes: '5 unidades', despues: '15 unidades', destino: 'inmediato', antesStock: 5, nuevoStock: 15 }],
        result: null, undoResult: null,
    };
    const llamadas: any[] = [];
    const tareas: any = {
        findOne: async () => ({ ...tarea }),
        count: async () => 0,
        update: async (_donde: any, cambios: any) => { tarea = { ...tarea, ...cambios }; return { affected: 1 }; },
    };
    let stock = opciones.stockActual ?? 5;
    const acciones: any = {
        ficha: async () => ({ id: 'p1', sku: 'A1', name: 'Sandalia', price: 100, salePrice: null, stock, vinculos: [] }),
        inventario: async (_a: any, cambio: any) => {
            llamadas.push(cambio);
            if (opciones.resultadoInventario) return opciones.resultadoInventario;
            stock = cambio.stock;
            return { resultado: 'aplicado', detalle: 'No está en ningún canal: quedó guardado.' };
        },
        pendientesDesde: async (_a: any, _ids: any, _d: any, campos: string[]) => { llamadas.push({ campos }); return []; },
    };
    const servicio = new TareasIaService(tareas, {} as any, {} as any, {} as any, {} as any, {} as any, acciones);
    return { servicio, llamadas, estado: () => tarea, ponerStock: (n: number) => { stock = n; } };
}

describe('tareas de stock: aplicar y deshacer', () => {
    it('aplica el stock calculado en la vista previa', async () => {
        const { servicio, llamadas, estado } = armar();
        await servicio.aplicar('u1', 's1', TAREA, PERMISOS);
        expect(llamadas).toEqual([{ id: 'p1', stock: 15 }]);
        expect(estado()).toMatchObject({ status: 'aplicada', result: [{ productId: 'p1', resultado: 'aplicado' }] });
    });

    it('si el stock cambió desde la vista previa, no se aplica sobre números viejos', async () => {
        const { servicio, llamadas, estado } = armar({ stockActual: 3 });
        await servicio.aplicar('u1', 's1', TAREA, PERMISOS);
        expect(llamadas).toEqual([]);
        expect(estado().result[0]).toMatchObject({ resultado: 'no se hizo', detalle: expect.stringContaining('stock cambió') });
    });

    it('lo publicado queda pendiente y se buscan solo las solicitudes de stock', async () => {
        const { servicio, llamadas } = armar({ resultadoInventario: { resultado: 'pendiente de aprobación', detalle: 'x' } });
        await servicio.aplicar('u1', 's1', TAREA, PERMISOS);
        expect(llamadas).toContainEqual({ campos: ['stock'] });
    });

    it('exige poder editar inventario y aprobar cambios', async () => {
        await expect(armar().servicio.aplicar('u1', 's1', TAREA, ['cambios.aprobar'])).rejects.toThrow('Para aplicar');
        await expect(armar().servicio.aplicar('u1', 's1', TAREA, ['inventario.editar'])).rejects.toThrow('Para aplicar');
    });

    it('deshacer devuelve el stock de antes si nadie lo tocó después', async () => {
        const base = armar();
        await base.servicio.aplicar('u1', 's1', TAREA, PERMISOS);
        base.llamadas.length = 0;
        await base.servicio.deshacer('u1', 's1', TAREA, PERMISOS);
        expect(base.llamadas).toEqual([{ id: 'p1', stock: 5 }]);
        expect(base.estado()).toMatchObject({ status: 'deshecha', undoResult: [{ productId: 'p1', resultado: 'deshecho' }] });
    });

    it('deshacer no pisa un stock que ya cambió (por ejemplo, por ventas)', async () => {
        const base = armar();
        await base.servicio.aplicar('u1', 's1', TAREA, PERMISOS);
        base.ponerStock(11);
        base.llamadas.length = 0;
        await base.servicio.deshacer('u1', 's1', TAREA, PERMISOS);
        expect(base.llamadas).toEqual([]);
        expect(base.estado().undoResult[0]).toMatchObject({ resultado: 'revisar', detalle: expect.stringContaining('ahora 11') });
    });
});
