import { BadRequestException } from '@nestjs/common';
import { EntityManager } from 'typeorm';

/**
 * Lo que se limpia al eliminar una cuenta o una tienda además de lo propio de la tienda (ver store-removal.ts): datos sueltos sin
 * llave foránea, y las personas que se quedan sin ninguna tienda (no se eliminan: podrán crear una al entrar).
 */

/** Datos que apuntan a la tienda sin llave foránea (o que la base solo dejaría «sin tienda»). Va ANTES de borrar la tienda. */
export async function borrarDatosSueltosDeTienda(manager: EntityManager, storeId: string): Promise<void> {
    for (const sql of [
        `DELETE FROM activity_events WHERE "storeId" = $1`,
        `DELETE FROM activity_sessions WHERE "storeId" = $1`,
        `DELETE FROM bulk_batches WHERE "storeId" = $1`,
        `DELETE FROM falabella_blocked_categories WHERE "storeId" = $1`,
        `DELETE FROM notifications WHERE "storeId" = $1`,
        // Los grupos de variantes solo quedarían «sin tienda»: se van con ella.
        `DELETE FROM product_groups WHERE "storeId" = $1`,
    ]) await manager.query(sql, [storeId]);
}

/** Datos sueltos de la persona que se elimina. Los pagos y liquidaciones NO se borran: se quedan sin cuenta. */
export async function borrarDatosSueltosDeUsuario(manager: EntityManager, userId: string): Promise<void> {
    for (const sql of [
        `DELETE FROM activity_events WHERE "userId" = $1`,
        `DELETE FROM activity_sessions WHERE "userId" = $1`,
        `DELETE FROM activity_daily WHERE "userId" = $1`,
        `DELETE FROM activity_hourly WHERE "userId" = $1`,
        `DELETE FROM privacy_consents WHERE "userId" = $1`,
        `DELETE FROM ai_usage_log WHERE "userId" = $1`,
        `DELETE FROM bulk_batches WHERE "userId" = $1`,
        `UPDATE payments SET "clientId" = NULL WHERE "clientId" = $1`,
        `UPDATE monthly_billings SET "clientId" = NULL WHERE "clientId" = $1`,
    ]) await manager.query(sql, [userId]);
}

/** Quienes, al irse estas tiendas, no quedan en ninguna otra (sin contar al equipo de Synkro ni a la cuenta que se elimina). */
export async function personasSinOtraTienda(manager: EntityManager, storeIds: string[], excluir: string | null = null): Promise<{ id: string; name: string; email: string }[]> {
    if (!storeIds.length) return [];
    return manager.query(
        `SELECT DISTINCT u.id, TRIM(CONCAT(u.name, ' ', u."lastName")) AS name, u.email
           FROM store_members m JOIN users u ON u.id = m."userId"
          WHERE m."storeId" = ANY($1::uuid[])
            AND u.role NOT IN ('admin', 'contador')
            AND ($2::uuid IS NULL OR u.id <> $2::uuid)
            AND NOT EXISTS (SELECT 1 FROM store_members o WHERE o."userId" = u.id AND NOT (o."storeId" = ANY($1::uuid[])))`,
        [storeIds, excluir],
    );
}

/** A quienes se quedan sin tienda se les permite crear la suya, aunque su cuenta naciera de una invitación. */
export async function permitirCrearTienda(manager: EntityManager, userIds: string[]): Promise<void> {
    if (userIds.length) await manager.query(`UPDATE users SET "createdFromInvitation" = false WHERE id = ANY($1::uuid[])`, [userIds]);
}

/** SKU que esta persona creó en tiendas ajenas y que el dueño de esa tienda ya usa: no se pueden pasar a su nombre. */
export async function skusEnConflicto(manager: EntityManager, userId: string): Promise<{ sku: string; tienda: string }[]> {
    return manager.query(
        `SELECT p.sku, s.name AS tienda FROM products p JOIN stores s ON s.id = p."storeId"
          WHERE p."ownerId" = $1 AND s."ownerId" <> $1
            AND EXISTS (SELECT 1 FROM products q WHERE q."ownerId" = s."ownerId" AND q.sku = p.sku)`,
        [userId],
    );
}

/** Lo que la persona creó en tiendas de otros pasa al dueño de cada tienda: no se borra con su cuenta. */
export async function pasarAlDuenoDeCadaTienda(manager: EntityManager, userId: string): Promise<void> {
    const choques = await skusEnConflicto(manager, userId);
    if (choques.length) {
        throw new BadRequestException(
            `No se puede eliminar todavía: esta persona creó en tiendas de otros productos cuyo SKU el dueño ya usa (${choques.slice(0, 5).map((c) => `${c.sku} en ${c.tienda}`).join(', ')}${choques.length > 5 ? '…' : ''}). Cambia esos SKU y vuelve a intentarlo.`,
        );
    }
    for (const tabla of ['products', 'product_groups', 'marketplace_connections', 'marketplace_orders']) {
        await manager.query(
            `UPDATE ${tabla} t SET "ownerId" = s."ownerId" FROM stores s WHERE s.id = t."storeId" AND t."ownerId" = $1 AND s."ownerId" <> $1`,
            [userId],
        );
    }
    await manager.query(
        `UPDATE marketplace_feeds f SET "ownerId" = s."ownerId" FROM marketplace_connections c JOIN stores s ON s.id = c."storeId"
          WHERE c.id = f."connectionId" AND f."ownerId" = $1 AND s."ownerId" <> $1`,
        [userId],
    );
}
