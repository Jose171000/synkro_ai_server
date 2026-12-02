import { Injectable, Logger } from '@nestjs/common';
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
    ) { }

    /** Los códigos bloqueados de la tienda. Nunca lanza: sin la lista, se trabaja como antes. */
    async idsDe(storeId?: string | null): Promise<Set<string>> {
        if (!storeId) return new Set();
        try {
            return new Set((await this.bloqueadas.find({ where: { storeId } })).map((b) => String(b.categoryId)));
        } catch (error: any) {
            this.logger.warn(`No se pudieron leer las categorías bloqueadas: ${error?.message}`);
            return new Set();
        }
    }

    listar(storeId: string) {
        return this.bloqueadas.find({ where: { storeId }, order: { createdAt: 'DESC' } });
    }

    async bloquear(storeId: string, datos: { categoryId: string; path?: string | null; reason?: string | null; sku?: string | null; createdBy?: string | null }) {
        const categoryId = String(datos.categoryId ?? '').trim();
        if (!storeId || !categoryId) return null;
        const previa = await this.bloqueadas.findOne({ where: { storeId, categoryId } });
        if (previa) return previa;
        const path = datos.path ?? (await this.categorias.findOne({ where: { marketplace: 'falabella', categoryId }, select: { id: true, name: true, labelText: true } }).catch(() => null))?.name ?? null;
        try {
            return await this.bloqueadas.save(this.bloqueadas.create({
                storeId, categoryId, path: path?.slice(0, 400) ?? null,
                reason: datos.reason?.slice(0, 500) ?? null, sku: datos.sku?.slice(0, 120) ?? null, createdBy: datos.createdBy ?? null,
            }));
        } catch (error: any) {
            // Dos rechazos a la vez de la misma categoría: la segunda ya está anotada.
            this.logger.warn(`Categoría ${categoryId} no anotada: ${error?.message}`);
            return null;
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
