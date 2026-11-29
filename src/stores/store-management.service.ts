import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { Store } from './entities/store.entity';
import { StoreAssignment } from './entities/store-assignment.entity';
import { AccionDeGestion, StoreManagementLog } from './entities/store-management-log.entity';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const nombreDe = (u: { name?: string; lastName?: string }) => `${u.name ?? ''} ${u.lastName ?? ''}`.trim();

/**
 * Qué tiendas gestiona la agencia y quiénes son sus responsables (docs/modulo-gestion-estrategia.md). Todo lo que cambia algo
 * es solo del superadmin: las rutas lo exigen. Cada cambio queda en el registro, dentro de la misma transacción.
 */
@Injectable()
export class StoreManagementService {
    constructor(
        @InjectRepository(Store) private readonly stores: Repository<Store>,
        @InjectRepository(StoreAssignment) private readonly asignaciones: Repository<StoreAssignment>,
    ) { }

    private async tienda(storeId: string, manager: EntityManager = this.stores.manager): Promise<Store> {
        const store = UUID.test(storeId ?? '') ? await manager.findOne(Store, { where: { id: storeId } }) : null;
        if (!store) throw new NotFoundException('Tienda no encontrada.');
        return store;
    }

    private anotar(manager: EntityManager, storeId: string, actorId: string, action: AccionDeGestion, targetUserId: string | null = null) {
        return manager.save(manager.create(StoreManagementLog, { store: { id: storeId } as Store, actorId, action, targetUserId }));
    }

    private vista(a: StoreAssignment) {
        return { userId: a.user.id, name: nombreDe(a.user), area: a.area, principal: a.principal };
    }

    /** Todas las tiendas, gestionadas o no, con su cuenta dueña y sus responsables (para el portafolio del superadmin). */
    async listar() {
        const [tiendas, filas] = await Promise.all([
            this.stores.find({ relations: { owner: true }, order: { createdAt: 'ASC' } }),
            this.asignaciones.find({ relations: { store: true, user: true }, order: { principal: 'DESC', createdAt: 'ASC' } }),
        ]);
        return tiendas.map((t) => {
            const responsables = filas.filter((a) => a.store.id === t.id).map((a) => ({ ...this.vista(a), email: a.user.email }));
            return {
                id: t.id,
                name: t.name,
                managed: t.managed,
                /** Gestionada pero sin nadie a cargo: lo suyo lo asume Synkro. */
                porAsignar: t.managed && responsables.length === 0,
                owner: t.owner ? { id: t.owner.id, name: nombreDe(t.owner), company: t.owner.nameCompany ?? null, email: t.owner.email } : null,
                responsables,
            };
        });
    }

    /** Los responsables de una tienda tal como los ve el cliente: sin correos. Vacío si no está gestionada. */
    async responsablesDeTienda(storeId: string) {
        const store = await this.tienda(storeId);
        if (!store.managed) return { managed: false, responsables: [] };
        const filas = await this.asignaciones.find({ where: { store: { id: storeId } }, relations: { user: true }, order: { principal: 'DESC', createdAt: 'ASC' } });
        return { managed: true, responsables: filas.map((a) => this.vista(a)) };
    }

    /** Pasa la tienda a gestión o a solo sincronización. Los responsables se conservan; sin gestión no dan acceso. */
    async cambiarGestion(actorId: string, storeId: string, managed: boolean) {
        return this.stores.manager.transaction(async (manager) => {
            const store = await this.tienda(storeId, manager);
            if (store.managed !== managed) {
                await manager.update(Store, { id: storeId }, { managed });
                await this.anotar(manager, storeId, actorId, managed ? 'pasar_a_gestion' : 'quitar_de_gestion');
            }
            return { id: storeId, managed };
        });
    }

    /**
     * Lo mismo para varias tiendas a la vez, todo o nada: pasarlas a gestión o a sincronización y, si se indica, asignarles un
     * responsable (solo a tiendas gestionadas).
     */
    async enLote(actorId: string, cambios: { storeIds: string[]; managed?: boolean; userId?: string; area?: string; principal?: boolean }) {
        const ids = [...new Set(cambios.storeIds)];
        const { managed, userId } = cambios;
        if (managed === undefined && !userId) throw new BadRequestException('No hay nada que cambiar.');
        if (managed === false && userId) throw new BadRequestException('No se asignan responsables a tiendas de solo sincronización.');
        return this.stores.manager.transaction(async (manager) => {
            const user = userId ? await this.responsableValido(manager, userId) : null;
            let cambiadas = 0;
            for (const id of ids) {
                const store = await this.tienda(id, manager);
                let gestionada = store.managed;
                if (managed !== undefined && managed !== gestionada) {
                    await manager.update(Store, { id }, { managed });
                    await this.anotar(manager, id, actorId, managed ? 'pasar_a_gestion' : 'quitar_de_gestion');
                    gestionada = managed;
                    cambiadas++;
                }
                if (user) {
                    if (!gestionada) throw new BadRequestException(`«${store.name}» no está en gestión: pásala a gestión primero.`);
                    await this.asignarEn(manager, actorId, id, user, cambios.area, cambios.principal);
                }
            }
            return { stores: ids.length, changed: cambiadas, assigned: user ? ids.length : 0 };
        });
    }

    private async responsableValido(manager: EntityManager, userId: string): Promise<User> {
        const user = UUID.test(userId ?? '')
            ? await manager.findOne(User, { where: { id: userId }, select: { id: true, name: true, lastName: true, isActive: true, approvalStatus: true } })
            : null;
        if (!user) throw new NotFoundException('Esa cuenta no existe.');
        if (!user.isActive || user.approvalStatus !== 'approved') throw new BadRequestException('Esa cuenta está desactivada o sin aprobar.');
        return user;
    }

    /** Dentro de una transacción: agrega o actualiza al responsable y deja siempre un principal si hay alguien. */
    private async asignarEn(manager: EntityManager, actorId: string, storeId: string, user: User, area?: string, principal?: boolean) {
        const todas = await manager.find(StoreAssignment, { where: { store: { id: storeId } }, relations: { user: true } });
        let fila = todas.find((a) => a.user.id === user.id);
        const nueva = !fila;
        if (!fila) fila = manager.create(StoreAssignment, { store: { id: storeId } as Store, user: { id: user.id } as User, area: null, principal: false });
        if (area !== undefined) fila.area = area.replace(/\s+/g, ' ').trim().slice(0, 60) || null;

        const hayPrincipal = todas.some((a) => a.principal);
        const pasaAPrincipal = (principal === true || !hayPrincipal) && !fila.principal;
        // Primero se quita el principal anterior: la base no admite dos a la vez.
        if (pasaAPrincipal && hayPrincipal) await manager.update(StoreAssignment, { store: { id: storeId }, principal: true }, { principal: false });
        if (pasaAPrincipal) fila.principal = true;
        await manager.save(fila);

        if (nueva) await this.anotar(manager, storeId, actorId, 'asignar_responsable', user.id);
        if (pasaAPrincipal) await this.anotar(manager, storeId, actorId, 'hacer_principal', user.id);
        return { userId: user.id, name: nombreDe(user), area: fila.area, principal: fila.principal };
    }

    async asignar(actorId: string, storeId: string, userId: string, area?: string, principal?: boolean) {
        return this.stores.manager.transaction(async (manager) => {
            const store = await this.tienda(storeId, manager);
            if (!store.managed) throw new BadRequestException('Primero pasa la tienda a gestión.');
            return this.asignarEn(manager, actorId, storeId, await this.responsableValido(manager, userId), area, principal);
        });
    }

    /** El atajo «asignar a todas sus tiendas gestionadas». Las tiendas que la cuenta cree después no lo heredan. */
    async asignarATodaLaCuenta(actorId: string, ownerId: string, userId: string, area?: string) {
        if (!UUID.test(ownerId ?? '')) throw new NotFoundException('Esa cuenta no existe.');
        return this.stores.manager.transaction(async (manager) => {
            const user = await this.responsableValido(manager, userId);
            const tiendas = await manager.find(Store, { where: { owner: { id: ownerId }, managed: true } });
            if (!tiendas.length) throw new BadRequestException('Esa cuenta no tiene tiendas gestionadas.');
            for (const t of tiendas) await this.asignarEn(manager, actorId, t.id, user, area);
            return { assigned: tiendas.length };
        });
    }

    /** Quita a un responsable. Si era el principal y quedan otros, el más antiguo pasa a serlo. */
    async quitar(actorId: string, storeId: string, userId: string) {
        return this.stores.manager.transaction(async (manager) => {
            await this.tienda(storeId, manager);
            const todas = await manager.find(StoreAssignment, { where: { store: { id: storeId } }, relations: { user: true }, order: { createdAt: 'ASC' } });
            const fila = todas.find((a) => a.user.id === userId);
            if (!fila) throw new NotFoundException('Esa persona no es responsable de la tienda.');
            await manager.delete(StoreAssignment, { id: fila.id });
            await this.anotar(manager, storeId, actorId, 'quitar_responsable', userId);

            const siguiente = fila.principal ? todas.find((a) => a.id !== fila.id) : undefined;
            if (siguiente) {
                await manager.update(StoreAssignment, { id: siguiente.id }, { principal: true });
                await this.anotar(manager, storeId, actorId, 'hacer_principal', siguiente.user.id);
            }
            return { removed: true, principal: siguiente?.user.id ?? null };
        });
    }
}
