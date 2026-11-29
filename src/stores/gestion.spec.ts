import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '../users/user-role';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { PERMISOS, PERMISOS_DEL_RESPONSABLE, permisosDeRol } from './permissions';
import { StoreManagementController } from './store-management.controller';
import { StoresService } from './stores.service';

/**
 * Lo que se protege: el responsable de la agencia entra solo a las tiendas GESTIONADAS que tiene a cargo, sin ser dueño, y solo un
 * superadmin decide qué se gestiona y quién está a cargo.
 */

const GESTIONADA = '11111111-1111-1111-1111-111111111111';
const SOLO_SYNC = '22222222-2222-2222-2222-222222222222';
const AJENA = '33333333-3333-3333-3333-333333333333';

const TIENDAS = [
    { id: GESTIONADA, name: 'Gestionada', managed: true },
    { id: SOLO_SYNC, name: 'Solo sync', managed: false },
    { id: AJENA, name: 'Ajena', managed: true },
];
const USUARIOS: Record<string, { id: string; role: string }> = {
    marta: { id: 'marta', role: UserRole.USER },
    jefe: { id: 'jefe', role: UserRole.ADMIN },
};

function construir(opciones: { miembros?: { storeId: string; userId: string; role: string }[]; aCargo?: { storeId: string; userId: string }[]; sinAsignaciones?: boolean }) {
    const miembros = opciones.miembros ?? [];
    const aCargo = opciones.aCargo ?? [];
    const tienda = (id: string) => TIENDAS.find((t) => t.id === id)!;
    // Como la base: la asignación solo cuenta si la consulta pide «gestionada» y la tienda lo está.
    const coincide = (a: { storeId: string; userId: string }, where: any) =>
        a.userId === where.user.id
        && (where.store.id === undefined || a.storeId === where.store.id)
        && (where.store.managed === undefined || tienda(a.storeId).managed === where.store.managed);

    const repoAsignaciones = {
        exist: jest.fn(async ({ where }: any) => aCargo.some((a) => coincide(a, where))),
        find: jest.fn(async ({ where }: any) => aCargo.filter((a) => coincide(a, where)).map((a) => ({ store: tienda(a.storeId) }))),
    };
    const repoMiembros = {
        findOne: jest.fn(async ({ where }: any) => {
            const m = miembros.find((x) => x.userId === where.user?.id && (where.store === undefined || x.storeId === where.store.id) && (where.role === undefined || x.role === where.role));
            return m ? { ...m, store: tienda(m.storeId), customRole: null } : null;
        }),
        find: jest.fn(async ({ where }: any) => miembros.filter((m) => m.userId === where.user.id).map((m) => ({ ...m, store: tienda(m.storeId), customRole: null }))),
        exist: jest.fn(async () => true),
    };
    const repoUsuarios = { findOne: jest.fn(async ({ where }: any) => USUARIOS[where.id] ?? null) };
    const repoTiendas = { exist: jest.fn(async ({ where }: any) => TIENDAS.some((t) => t.id === where.id)) };

    return new StoresService(
        repoTiendas as any, repoMiembros as any, {} as any, repoUsuarios as any, {} as any, {} as any, {} as any, undefined,
        opciones.sinAsignaciones ? undefined : (repoAsignaciones as any),
    );
}

describe('permisos del responsable', () => {
    it('son los de un editor más aprobar cambios y entregas: sin conectar canales', () => {
        expect([...PERMISOS_DEL_RESPONSABLE].sort()).toEqual([...permisosDeRol('editor'), 'cambios.aprobar', 'estrategia.aprobar'].sort());
        expect(PERMISOS_DEL_RESPONSABLE).not.toContain('canales.conectar');
    });
});

describe('acceso del responsable', () => {
    const marta = [{ storeId: GESTIONADA, userId: 'marta' }, { storeId: SOLO_SYNC, userId: 'marta' }];

    it('entra a la tienda gestionada que tiene a cargo, sin ser miembro ni dueño', async () => {
        const acceso = await construir({ aCargo: marta }).requireAccess('marta', GESTIONADA);
        expect(acceso).toMatchObject({ role: 'viewer', roleName: 'Responsable Synkro' });
        expect(acceso.permissions).toContain('cambios.aprobar');
    });

    it('no administra el equipo: lo que exige ser dueño o editor se le niega', async () => {
        const stores = construir({ aCargo: marta });
        await expect(stores.requireAccess('marta', GESTIONADA, 'owner')).rejects.toBeInstanceOf(ForbiddenException);
        await expect(stores.requireAccess('marta', GESTIONADA, 'editor')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('no entra a una tienda de solo sincronización aunque siga asignado, ni a una gestionada que no es suya', async () => {
        const stores = construir({ aCargo: marta });
        await expect(stores.requireAccess('marta', SOLO_SYNC)).rejects.toBeInstanceOf(ForbiddenException);
        await expect(stores.requireAccess('marta', AJENA)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('si además es miembro, suma permisos y conserva su rol', async () => {
        const stores = construir({ aCargo: marta, miembros: [{ storeId: GESTIONADA, userId: 'marta', role: 'viewer' }] });
        const acceso = await stores.requireAccess('marta', GESTIONADA);
        expect(acceso).toMatchObject({ role: 'viewer', roleName: 'Lector' });
        expect(acceso.permissions).toContain('productos.editar');
    });

    it('un miembro que no está a cargo sigue igual', async () => {
        const stores = construir({ miembros: [{ storeId: GESTIONADA, userId: 'marta', role: 'viewer' }] });
        expect((await stores.requireAccess('marta', GESTIONADA)).permissions).toEqual(permisosDeRol('viewer'));
    });

    it('sin el repositorio de asignaciones nadie entra como responsable', async () => {
        await expect(construir({ aCargo: marta, sinAsignaciones: true }).requireAccess('marta', GESTIONADA)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('la lista de tiendas muestra las que tiene a cargo y están gestionadas, y una es su tienda por defecto', async () => {
        const stores = construir({ aCargo: marta });
        jest.spyOn(stores, 'canCreateStores').mockResolvedValue(false);
        const { stores: lista } = await stores.listMine('marta');
        expect(lista.map((t) => t.id)).toEqual([GESTIONADA]);
        expect(lista[0]).toMatchObject({ role: 'viewer', responsable: true, managed: true, publicEnabled: false });
        expect(await stores.defaultStoreId('marta')).toBe(GESTIONADA);
    });

    it('un superadmin asignado sigue siendo dueño en la lista', async () => {
        const stores = construir({ aCargo: [{ storeId: GESTIONADA, userId: 'jefe' }] });
        jest.spyOn(stores, 'canCreateStores').mockResolvedValue(true);
        jest.spyOn(stores, 'ensureDefaultStore').mockResolvedValue();
        const { stores: lista } = await stores.listMine('jefe');
        expect(lista[0]).toMatchObject({ role: 'owner', permissions: [...PERMISOS] });
    });
});

describe('quién cambia la gestión', () => {
    const intentar = (role: string) => {
        const guard = new RolesGuard({ getAllAndOverride: () => Reflect.getMetadata(ROLES_KEY, StoreManagementController) } as any);
        return guard.canActivate({ getHandler: () => null, getClass: () => StoreManagementController, switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }) } as any);
    };

    it('solo un superadmin, con sesión y comprobando el rol', () => {
        const guards = (Reflect.getMetadata('__guards__', StoreManagementController) ?? []).map((g: any) => g.name);
        expect(guards).toEqual(['JwtAuthGuard', 'RolesGuard']);
        expect(Reflect.getMetadata(ROLES_KEY, StoreManagementController)).toEqual([UserRole.ADMIN]);
        expect(intentar(UserRole.ADMIN)).toBe(true);
        for (const rol of [UserRole.USER, UserRole.ACCOUNTANT]) expect(() => intentar(rol)).toThrow(ForbiddenException);
    });
});
