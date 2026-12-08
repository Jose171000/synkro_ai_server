import { Injectable, Logger, Optional } from '@nestjs/common';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../users/user-role';
import { NotificationsService } from '../notifications/notifications.service';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CategoriaBloqueada } from './entities/categoria-bloqueada.entity';
import { MarketplaceCategory } from './entities/marketplace-category.entity';
import { Product } from '../products/entities/product.entity';

/** En el producto: categorías que tuvo y se le quitaron porque la tienda no las puede usar (para avisar si se habilitan). */
export const CLAVE_CATEGORIA_RETIRADA = '_categoriaNoHabilitada';

/**
 * Las categorías de Falabella que cada tienda no puede usar. Se aprenden del rechazo de Falabella («Provided category is not visible»)
 * o se anotan a mano; la IA y la publicación las saltan solo en esa tienda, y se pueden volver a habilitar.
 */
@Injectable()
export class CategoriasBloqueadasService {
    private readonly logger = new Logger('CategoriasBloqueadas');

    constructor(
        @InjectRepository(CategoriaBloqueada) private readonly bloqueadas: Repository<CategoriaBloqueada>,
        @InjectRepository(MarketplaceCategory) private readonly categorias: Repository<MarketplaceCategory>,
        @InjectRepository(Product) private readonly productos: Repository<Product>,
        @Optional() @InjectRepository(User) private readonly usuarios?: Repository<User>,
        @Optional() private readonly avisos?: NotificationsService,
    ) { }

    /** Los códigos bloqueados de la tienda. Nunca lanza: sin la lista, se trabaja como antes. */
    async idsDe(storeId?: string | null): Promise<Set<string>> {
        if (!storeId) return new Set();
        try {
            return new Set((await this.bloqueadas.find({ where: { storeId } })).filter((b) => !b.pendiente).map((b) => String(b.categoryId)));
        } catch (error: any) {
            this.logger.warn(`No se pudieron leer las categorías bloqueadas: ${error?.message}`);
            return new Set();
        }
    }

    listar(storeId: string) {
        return this.bloqueadas.find({ where: { storeId }, order: { createdAt: 'DESC' } });
    }

    async bloquear(storeId: string, datos: { categoryId: string; path?: string | null; reason?: string | null; sku?: string | null; createdBy?: string | null; pendiente?: boolean }) {
        const categoryId = String(datos.categoryId ?? '').trim();
        if (!storeId || !categoryId) return null;
        const previa = await this.bloqueadas.findOne({ where: { storeId, categoryId } });
        if (previa) {
            // Estaba «por decidir» y ahora sí se bloquea.
            if (previa.pendiente && !datos.pendiente) { previa.pendiente = false; return this.bloqueadas.save(previa); }
            return previa;
        }
        const path = datos.path ?? (await this.categorias.findOne({ where: { marketplace: 'falabella', categoryId }, select: { id: true, name: true, labelText: true } }).catch(() => null))?.name ?? null;
        try {
            return await this.bloqueadas.save(this.bloqueadas.create({
                storeId, categoryId, path: path?.slice(0, 400) ?? null,
                reason: datos.reason?.slice(0, 500) ?? null, sku: datos.sku?.slice(0, 120) ?? null, createdBy: datos.createdBy ?? null,
                pendiente: !!datos.pendiente,
            }));
        } catch (error: any) {
            // Dos rechazos a la vez de la misma categoría: la segunda ya está anotada.
            this.logger.warn(`Categoría ${categoryId} no anotada: ${error?.message}`);
            return null;
        }
    }

    /**
     * Falabella rechazó la categoría para la tienda. Si la tienda ya tiene fichas publicadas en ella no se bloquea sola: queda «por
     * decidir» y se avisa al superadmin y al dueño de la tienda. Si no, se bloquea.
     */
    async anotarRechazo(storeId: string, datos: { categoryId: string; reason?: string | null; sku?: string | null }): Promise<'bloqueada' | 'por_decidir'> {
        const categoryId = String(datos.categoryId).trim();
        const previa = await this.bloqueadas.findOne({ where: { storeId, categoryId } });
        if (previa) return previa.pendiente ? 'por_decidir' : 'bloqueada';
        if (!(await this.tienePublicaciones(storeId, categoryId))) {
            await this.bloquear(storeId, { ...datos, categoryId });
            return 'bloqueada';
        }
        const anotada = await this.bloquear(storeId, { ...datos, categoryId, pendiente: true });
        if (anotada) await this.avisarPorDecidir(storeId, anotada.path ?? categoryId, categoryId, datos.sku);
        return 'por_decidir';
    }

    private async tienePublicaciones(storeId: string, categoryId: string): Promise<boolean> {
        try {
            const filas = await this.productos.query(
                `SELECT 1 FROM listing_links l JOIN products p ON p.id = l."productId"
                  WHERE l.marketplace = 'falabella' AND l."syncStatus" = 'published' AND p."storeId" = $1
                    AND COALESCE(NULLIF(p."marketplaceIds"::jsonb ->> 'falabella_category_id', ''), NULLIF(p."aiAttributes"::jsonb ->> 'falabella_category_id', '')) = $2
                  LIMIT 1`,
                [storeId, categoryId],
            );
            return (filas?.length ?? 0) > 0;
        } catch (error: any) {
            // Ante la duda no se bloquea sola.
            this.logger.warn(`No se pudo comprobar si hay fichas en la categoría ${categoryId}: ${error?.message}`);
            return true;
        }
    }

    private async avisarPorDecidir(storeId: string, ruta: string, categoryId: string, sku?: string | null) {
        try {
            const admins = await this.usuarios?.find({ where: { role: UserRole.ADMIN, isActive: true } as any }) ?? [];
            const fila = (await this.productos.query('SELECT name, "ownerId" FROM stores WHERE id = $1', [storeId]))?.[0];
            const tienda = fila?.name ?? 'una tienda';
            // También decide el dueño de la tienda: el apartado es suyo.
            const destinatarios = [...new Set([...admins.map((a) => a.id), fila?.ownerId].filter(Boolean))] as string[];
            for (const destinatario of destinatarios) {
                await this.avisos?.notify(destinatario, {
                    type: 'publish-error', severity: 'warning', marketplace: 'falabella', storeId,
                    title: `Categoría por decidir en ${tienda}`,
                    body: `Falabella rechazó «${ruta}» (${categoryId})${sku ? ` con ${sku}` : ''}, pero la tienda ya publica en ella. Decide en Marketplaces › Categorías bloqueadas.`.slice(0, 500),
                } as any).catch(() => undefined);
            }
        } catch (error: any) {
            this.logger.warn(`No se pudo avisar de la categoría por decidir: ${error?.message}`);
        }
    }

    /** La vuelve a habilitar y dice qué productos la perdieron por el bloqueo y con cuál quedaron. */
    async habilitar(storeId: string, categoryId: string) {
        await this.bloqueadas.delete({ storeId, categoryId });
        const afectados = await this.productos.createQueryBuilder('p')
            .where('p."storeId" = :storeId', { storeId })
            .andWhere(`jsonb_exists(COALESCE(p."aiAttributes"::jsonb -> '${CLAVE_CATEGORIA_RETIRADA}', '[]'::jsonb), :categoryId)`, { categoryId })
            .getMany();
        const salida: { id: string; sku: string; nombre: string; categoriaActual: string | null }[] = [];
        for (const p of afectados) {
            const atributos: Record<string, any> = { ...((p.aiAttributes as any) || {}) };
            atributos[CLAVE_CATEGORIA_RETIRADA] = (atributos[CLAVE_CATEGORIA_RETIRADA] ?? []).filter((id: string) => String(id) !== categoryId);
            await this.productos.update(p.id, { aiAttributes: atributos } as any);
            salida.push({ id: p.id, sku: p.sku, nombre: p.name, categoriaActual: (p.marketplaceIds as any)?.falabella_category_id ?? atributos.falabella_category_id ?? null });
        }
        return { habilitada: categoryId, afectados: salida };
    }
}

/** El producto sin su categoría de Falabella, anotando cuál se le quitó. No toca nada más. */
export function sinCategoriaNoHabilitada(product: { aiAttributes?: any; marketplaceIds?: any }, categoryId: string) {
    const atributos: Record<string, any> = { ...((product.aiAttributes as any) || {}) };
    atributos[CLAVE_CATEGORIA_RETIRADA] = [...new Set([...(atributos[CLAVE_CATEGORIA_RETIRADA] ?? []).map(String), String(categoryId)])].slice(-10);
    delete atributos.falabella_category_id;
    delete atributos._categoriaVerificada;
    delete atributos._categoriaManual;
    delete atributos._categoriaAprobada;
    const ids: Record<string, any> = { ...((product.marketplaceIds as any) || {}) };
    delete ids.falabella_category_id;
    return { atributos, ids };
}
