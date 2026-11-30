import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Product } from '../products/entities/product.entity';
import { ProductsService } from '../products/products.service';
import { AiService } from '../ai/ai.service';
import { RipleyCatalogoService } from '../sync/ripley/ripley-catalogo.service';

/** Una categoría solo sirve de referencia si la usan al menos estos productos de la misma carga. */
const MINIMO_PARA_REFERENCIA = 2;
const MAX_PRODUCTOS = 200;

/** Un producto suelto, o un grupo de variantes (comparte categoría, así que se decide una vez). */
interface Unidad { productos: Product[]; categoria: string | null }

/**
 * Al terminar una carga masiva, la IA categoriza cada fila por su cuenta y productos del mismo tipo pueden quedar con categorías de
 * Ripley distintas (o uno sin ninguna). Antes de enviar se comparan: quien no tiene categoría, o tiene una distinta a la de sus
 * parecidos, adopta la de ellos SOLO si además pasa la verificación de categoría. Nunca se inventa una que la carga no haya usado.
 */
@Injectable()
export class AlinearCategoriasRipley {
    constructor(
        @InjectRepository(Product) private readonly productos: Repository<Product>,
        private readonly productsService: ProductsService,
        private readonly ai: AiService,
        private readonly catalogo: RipleyCatalogoService,
    ) { }

    /** Devuelve los SKU a los que se les cambió (o asignó) la categoría. Un fallo en uno no detiene a los demás. */
    async alinear(scope: { userId: string; storeId?: string }, productIds: string[]): Promise<string[]> {
        if (!scope.storeId || productIds.length < MINIMO_PARA_REFERENCIA) return [];
        const filas = await this.productos.find({ where: { id: In(productIds), store: { id: scope.storeId } } as any, relations: { group: true } });

        const porUnidad = new Map<string, Unidad>();
        for (const p of filas) {
            const clave = (p as any).group?.id ?? p.id;
            const unidad = porUnidad.get(clave) ?? { productos: [], categoria: null };
            unidad.productos.push(p);
            unidad.categoria = unidad.categoria ?? (String((p.marketplaceIds as any)?.ripley_category_id ?? '').trim() || null);
            porUnidad.set(clave, unidad);
        }
        const unidades = [...porUnidad.values()].slice(0, MAX_PRODUCTOS);

        const usos = new Map<string, number>();
        for (const u of unidades) if (u.categoria) usos.set(u.categoria, (usos.get(u.categoria) ?? 0) + 1);
        const referencias: { id: string; ruta: string }[] = [];
        for (const [id, n] of usos) {
            if (n < MINIMO_PARA_REFERENCIA) continue;
            const ruta = await this.catalogo.rutaDe(id).catch(() => null);
            if (ruta) referencias.push({ id, ruta });
        }
        if (!referencias.length) return [];

        // Lo ya enviado a Ripley no se toca. Si todos están en la categoría de referencia no hay nada que preguntar.
        const candidatas = unidades.filter((u) => !u.productos.some((p) => (p.aiAttributes as any)?.ripley_envio));
        if (candidatas.every((u) => u.categoria === referencias[0].id)) return [];

        const rutas = new Map<string, string | null>();
        for (const u of unidades) {
            if (u.categoria && !rutas.has(u.categoria)) rutas.set(u.categoria, await this.catalogo.rutaDe(u.categoria).catch(() => null));
        }
        const propuestas = await this.ai.igualarCategorias(
            unidades.map((u) => ({
                nombre: u.productos[0].name,
                tipo: (u.productos[0].aiAttributes as any)?.vision?.productType ?? null,
                categoria: u.categoria ? rutas.get(u.categoria) ?? u.categoria : null,
            })),
            referencias,
        );

        const cambiados: string[] = [];
        for (const { indice, categoriaId } of propuestas) {
            const unidad = unidades[indice];
            const destino = referencias.find((r) => r.id === categoriaId);
            if (!unidad || !destino || unidad.categoria === destino.id || !candidatas.includes(unidad)) continue;
            try {
                const primero = unidad.productos[0];
                const veredicto = await this.ai.verificarCategoria(primero.name, primero.description ?? '', (primero.aiAttributes as any)?.vision ?? null, destino.ruta);
                if (!veredicto.ok || veredicto.incierta) continue;
                await this.cambiar(scope, unidad, destino);
                cambiados.push(...unidad.productos.map((p) => p.sku));
            } catch (error: any) {
                console.warn(`[AlinearCategorias] ${unidad.productos[0].sku}: ${error?.message}`);
            }
        }
        return cambiados;
    }

    /** Pone la categoría y vuelve a llenar sus atributos (los de la categoría anterior no sirven). Si falla, todo queda como estaba. */
    private async cambiar(scope: { userId: string; storeId?: string }, unidad: Unidad, destino: { id: string; ruta: string }) {
        const antes = unidad.productos.map((p) => ({ id: p.id, marketplaceIds: p.marketplaceIds, aiAttributes: p.aiAttributes }));
        const primero = unidad.productos[0];
        try {
            for (const p of unidad.productos) {
                const { ripley_attributes: _, ...atributos } = ((p.aiAttributes as any) || {}) as Record<string, any>;
                p.marketplaceIds = { ...((p.marketplaceIds as any) || {}), ripley_category_id: destino.id, ripley_category_path: destino.ruta } as any;
                p.aiAttributes = atributos as any;
                await this.productos.save(p);
            }
            await this.productsService.prepararParaRipley(primero.id, scope.userId, { guardar: true, alGrupo: unidad.productos.length > 1 }, scope.storeId);
            // Las demás variantes llevan los mismos atributos; su color y talla salen de sus propios valores al enviar.
            if (unidad.productos.length > 1) {
                const llenos = (await this.productos.findOne({ where: { id: primero.id } }))?.aiAttributes as any;
                for (const p of unidad.productos.slice(1)) {
                    p.aiAttributes = { ...((p.aiAttributes as any) || {}), ripley_attributes: llenos?.ripley_attributes ?? {} } as any;
                    await this.productos.save(p);
                }
            }
        } catch (error) {
            for (const a of antes) await this.productos.update(a.id, { marketplaceIds: a.marketplaceIds, aiAttributes: a.aiAttributes } as any);
            throw error;
        }
    }
}
