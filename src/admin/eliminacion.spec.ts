import { BadRequestException } from '@nestjs/common';
import { EliminacionService } from './eliminacion.service';
import { pasarAlDuenoDeCadaTienda } from '../stores/limpieza-de-cuenta';

const T = { id: '11111111-1111-1111-1111-111111111111', nombre: 'Wompet' };

function armar(datos: { publicaciones?: any[]; retiros?: number; cargas?: number; sinTienda?: any[] } = {}) {
    const ds: any = {
        query: jest.fn(async (sql: string) => {
            if (sql.includes('FROM stores WHERE')) return [T];
            if (sql.includes('FROM listing_links')) return datos.publicaciones ?? [];
            if (sql.includes('marketplace_feeds')) return [{ n: datos.retiros ?? 0 }];
            if (sql.includes('bulk_batches')) return [{ n: datos.cargas ?? 0 }];
            if (sql.includes('GROUP BY 1')) return [{ id: T.id, n: 3 }];
            if (sql.includes('FROM products WHERE "storeId" = ANY')) return [{ n: 3 }];
            return [];
        }),
        manager: { query: jest.fn(async (sql: string) => (sql.includes('FROM store_members') ? datos.sinTienda ?? [] : [])) },
    };
    const retiro: any = {
        estado: jest.fn(async () => ({ ultimo: null })),
        vistaPrevia: jest.fn(async () => ({ cuentas: [{ connectionId: 'c1', controlable: true }, { connectionId: 'c2', controlable: false }] })),
        iniciar: jest.fn(async () => ({ id: '1', total: 6 })),
    };
    return { svc: new EliminacionService(ds, retiro), retiro };
}

const pub = (extra: Partial<{ marketplace: string; conectada: boolean; importado: boolean; cantidad: number }> = {}) =>
    ({ tienda: T.nombre, marketplace: 'falabella', cuenta: 'WOMPET', conectada: true, importado: false, cantidad: 2, ...extra });

describe('antes de eliminar una cuenta o tienda', () => {
    it('no deja borrar mientras queden publicaciones que Synkro puede retirar', async () => {
        const { svc } = armar({ publicaciones: [pub(), pub({ marketplace: 'mercadolibre', cantidad: 4 })] });
        await expect(svc.exigirQueSePuedaEliminar({ storeId: T.id }, 'admin')).rejects.toThrow(/Todavía hay 6 publicaciones/);
    });

    it('las importadas y las que Synkro no puede quitar no frenan, y se distinguen en la vista previa', async () => {
        const { svc } = armar({ publicaciones: [pub({ importado: true }), pub({ marketplace: 'yavendio' }), pub({ conectada: false })] });
        await expect(svc.exigirQueSePuedaEliminar({ storeId: T.id }, 'admin')).resolves.toBeUndefined();
        const vista = await svc.vistaPrevia({ storeId: T.id }, 'admin');
        expect(vista.publicaciones.map((p) => p.tipo)).toEqual(['importada', 'manual', 'manual']);
        expect(vista.tiendas[0]).toMatchObject({ nombre: 'Wompet', productos: 3 });
    });

    it('espera a que Falabella confirme el retiro', async () => {
        const { svc } = armar({ retiros: 1 });
        await expect(svc.exigirQueSePuedaEliminar({ storeId: T.id }, 'admin')).rejects.toThrow(/no confirma el retiro/);
    });

    it('«dejar las publicaciones» salta el freno, pero una carga en curso frena siempre', async () => {
        await expect(armar({ publicaciones: [pub()] }).svc.exigirQueSePuedaEliminar({ storeId: T.id }, 'admin', true)).resolves.toBeUndefined();
        await expect(armar({ cargas: 1 }).svc.exigirQueSePuedaEliminar({ storeId: T.id }, 'admin', true)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('retira solo en las cuentas controlables y no toca las importadas salvo que se pida', async () => {
        const { svc, retiro } = armar();
        const r = await svc.retirar({ storeId: T.id }, 'admin');
        expect(r.total).toBe(6);
        expect(retiro.iniciar).toHaveBeenCalledWith({ userId: 'admin', storeId: T.id }, { accion: 'remove', connectionIds: ['c1'], incluirImportados: false }, 'Wompet');
    });
});

describe('lo que la persona creó en tiendas ajenas', () => {
    it('pasa al dueño de cada tienda', async () => {
        const sentencias: string[] = [];
        const manager: any = { query: jest.fn(async (sql: string) => { sentencias.push(sql); return []; }) };
        await pasarAlDuenoDeCadaTienda(manager, 'u1');
        const cambios = sentencias.filter((s) => s.startsWith('UPDATE'));
        expect(cambios).toHaveLength(5);
        expect(cambios.every((s) => s.includes('SET "ownerId" = s."ownerId"'))).toBe(true);
    });

    it('si un SKU chocaría con uno del dueño, no se borra nada y se dice cuál', async () => {
        const manager: any = { query: jest.fn(async () => [{ sku: 'ABC-1', tienda: 'Rivesi' }]) };
        await expect(pasarAlDuenoDeCadaTienda(manager, 'u1')).rejects.toThrow(/ABC-1 en Rivesi/);
        expect(manager.query).toHaveBeenCalledTimes(1);
    });
});
