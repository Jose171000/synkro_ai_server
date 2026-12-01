import { EntityManager } from 'typeorm';

/**
 * Pasa una tienda de un dueño a otro. Además de quién figura como dueño, lo de esa tienda que está a nombre del dueño
 * anterior pasa al nuevo: de eso dependen los avisos de los canales, el enlace público y lo que se borra al eliminar una cuenta.
 * Lo que creó otra persona del equipo, lo de otras tiendas y los productos antiguos sin tienda no se tocan.
 *
 * Debe ejecutarse dentro de una transacción. El dueño anterior queda como Editor: nadie pierde la tienda de su lista.
 */
export interface ResumenDeTraspaso {
    productos: number;
    /** Productos que siguen a nombre del anterior porque el nuevo dueño ya tiene otro con ese SKU. Se ven igual en la tienda. */
    productosRepetidos: number;
    canales: number;
    pedidos: number;
}

export async function traspasarTienda(manager: EntityManager, storeId: string, anterior: string, nuevo: string): Promise<ResumenDeTraspaso> {
    const cambiar = async (sql: string): Promise<number> => {
        const filas = await manager.query(`${sql} RETURNING 1`, [storeId, anterior, nuevo]);
        return Array.isArray(filas) ? (Array.isArray(filas[0]) ? filas[0].length : filas.length) : 0;
    };

    await cambiar(`UPDATE stores SET "ownerId" = $3 WHERE id = $1 AND "ownerId" = $2`);
    await manager.query(`UPDATE store_members SET role = 'editor', "customRoleId" = NULL WHERE "storeId" = $1 AND role = 'owner' AND "userId" <> $2`, [storeId, nuevo]);
    await manager.query(`UPDATE store_members SET role = 'owner', "customRoleId" = NULL WHERE "storeId" = $1 AND "userId" = $2`, [storeId, nuevo]);

    // Los envíos en curso se avisan a quien figure en ellos; no tienen tienda, se llega por su cuenta del canal.
    await cambiar(
        `UPDATE marketplace_feeds SET "ownerId" = $3 WHERE "ownerId" = $2
            AND "connectionId" IN (SELECT id FROM marketplace_connections WHERE "storeId" = $1)`,
    );
    // El SKU es único por dueño: los que chocarían con uno del nuevo dueño se quedan como están (la tienda los muestra igual).
    const productos = await cambiar(
        `UPDATE products p SET "ownerId" = $3 WHERE p."storeId" = $1 AND p."ownerId" = $2
            AND NOT EXISTS (SELECT 1 FROM products q WHERE q."ownerId" = $3 AND q.sku = p.sku)`,
    );
    const [{ n }] = await manager.query(`SELECT COUNT(*)::int AS n FROM products WHERE "storeId" = $1 AND "ownerId" = $2`, [storeId, anterior]);
    await cambiar(`UPDATE product_groups SET "ownerId" = $3 WHERE "storeId" = $1 AND "ownerId" = $2`);
    const canales = await cambiar(`UPDATE marketplace_connections SET "ownerId" = $3 WHERE "storeId" = $1 AND "ownerId" = $2`);
    const pedidos = await cambiar(`UPDATE marketplace_orders SET "ownerId" = $3 WHERE "storeId" = $1 AND "ownerId" = $2`);

    return { productos, productosRepetidos: n, canales, pedidos };
}
