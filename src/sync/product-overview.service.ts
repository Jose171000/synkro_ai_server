import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { Product } from '../products/entities/product.entity';
import { ListingLink } from './entities/listing-link.entity';
import { FalabellaApiService } from './falabella/falabella-api.service';
import { SyncScope, SyncService } from './sync.service';
import { CLAVE_CATEGORIAS_WOO } from './woo/woo-categorias';
import { categoriasAsignadas, datosQueFaltan, estadoDeCanal, nombreDeCanal } from '../products/completitud';

export interface ResumenDeProducto {
    categories: {
        falabella: { id: string; path: string | null } | null;
        mercadolibre: { id: string } | null;
        ripley: { id: string; path: string | null } | null;
        woocommerce: { id: string; path: string | null } | null;
        internal: string | null;
    };
    channels: {
        linkId: string;
        marketplace: string;
        channel: string;
        account: string | null;
        /** published | pending | paused | error | removed (una pausa del usuario cuenta como paused). */
        status: string;
        statusLabel: string;
        error: string | null;
        permalink: string | null;
        /** Varias tiendas desde una sola publicación (Intercorp): la dirección en cada una. */
        publicLinks: { tienda: string; nombre: string; url: string }[] | null;
    }[];
    completeness: {
        ready: boolean;
        /** Lo básico que falta para publicar en cualquier canal. */
        missing: string[];
        /** Lo que falta específicamente para un canal, con las mismas reglas con las que se publica. */
        byChannel: Record<string, { ready: boolean; missing: string[] }>;
    };
}

export const MAX_PRODUCTOS_POR_CONSULTA = 500;

/** Las publicaciones vivas de un producto (las retiradas no cuentan). */
function canalesDe(links: ListingLink[]): ResumenDeProducto['channels'] {
    return links
        .filter((l) => l.syncStatus !== 'removed')
        .map((l) => ({
            linkId: l.id,
            marketplace: l.marketplace,
            channel: nombreDeCanal(l.marketplace),
            account: l.connection?.label || l.connection?.externalNickname || null,
            status: l.pausedByUser && l.syncStatus === 'published' ? 'paused' : l.syncStatus,
            statusLabel: estadoDeCanal(l),
            error: l.lastError ?? null,
            permalink: l.permalink ?? null,
            publicLinks: l.publicLinks ?? null,
        }));
}

/**
 * Lo que la lista de productos muestra de cada uno: la categoría real que tiene en cada canal, el estado real de cada
 * publicación y qué le falta para poder publicarse (con las mismas reglas que se aplican al publicar, no una copia).
 */
@Injectable()
export class ProductOverviewService {
    private readonly logger = new Logger(ProductOverviewService.name);

    constructor(
        @InjectRepository(Product) private readonly productRepository: Repository<Product>,
        @InjectRepository(ListingLink) private readonly listingLinkRepository: Repository<ListingLink>,
        private readonly sync: SyncService,
        private readonly falabellaApi: FalabellaApiService,
    ) { }

    /** La categoría de WooCommerce que Synkro eligió para el producto (de la primera tienda que la tenga). */
    private categoriaWoo(p: Product): { id: string; path: string | null } | null {
        const elegida = Object.values(((p.aiAttributes as any)?.[CLAVE_CATEGORIAS_WOO] ?? {}) as Record<string, { id?: number; ruta?: string }>).find((c) => c?.id);
        return elegida ? { id: String(elegida.id), path: elegida.ruta ?? null } : null;
    }

    /**
     * Solo dónde está publicado cada producto, sin calcular qué le falta (no consulta a ningún canal).
     * No filtra por tienda: los ids tienen que venir de una consulta que ya lo hizo.
     */
    async publicacionesDe(ids: string[]): Promise<Map<string, ResumenDeProducto['channels']>> {
        if (!ids.length) return new Map();
        const enlaces = await this.listingLinkRepository.find({
            where: { product: { id: In(ids) } },
            relations: { product: true, connection: true },
        });
        return new Map(ids.map((id) => [id, canalesDe(enlaces.filter((e) => e.product.id === id))]));
    }

    async obtener(scope: SyncScope, ids: string[]): Promise<Record<string, ResumenDeProducto>> {
        const unicos = [...new Set(ids.filter(Boolean))].slice(0, MAX_PRODUCTOS_POR_CONSULTA);
        if (!unicos.length) return {};

        const productos = await this.productRepository.find({
            where: [
                { id: In(unicos), store: { id: scope.storeId } },
                { id: In(unicos), store: IsNull(), owner: { id: scope.userId } },
            ],
        });
        if (!productos.length) return {};

        const enlaces = await this.listingLinkRepository.find({
            where: { product: { id: In(productos.map((p) => p.id)) } },
            relations: { product: true, connection: true },
        });
        const porProducto = new Map<string, ListingLink[]>();
        for (const e of enlaces) porProducto.set(e.product.id, [...(porProducto.get(e.product.id) ?? []), e]);

        // Falabella: credenciales y árbol de categorías (en caché) una sola vez para toda la página.
        const credenciales = await this.sync.resolveConnection(scope.storeId, 'falabella')
            .then((c) => this.sync.credentialsOf(c))
            .catch(() => null);
        const rutas = new Map<string, string>();
        if (credenciales && productos.some((p) => categoriasAsignadas(p).falabella)) {
            for (const c of await this.falabellaApi.getCategories(credenciales).catch(() => [])) rutas.set(String(c.id), c.path);
        }

        const salida: Record<string, ResumenDeProducto> = {};
        for (const p of productos) {
            const links = porProducto.get(p.id) ?? [];
            const cats = categoriasAsignadas(p);
            const missing = datosQueFaltan(p);
            const byChannel: Record<string, { ready: boolean; missing: string[] }> = {};

            const apuntaAFalabella = links.some((l) => l.marketplace === 'falabella' && l.syncStatus !== 'removed') || (p.targetMarketplaces ?? []).includes('falabella');
            if (apuntaAFalabella) {
                const f = await this.faltaEnFalabella(p, cats.falabella, credenciales);
                byChannel.falabella = { ready: f.length === 0, missing: f };
            }

            salida[p.id] = {
                categories: {
                    falabella: cats.falabella ? { id: cats.falabella, path: rutas.get(cats.falabella) ?? null } : null,
                    mercadolibre: cats.mercadolibre ? { id: cats.mercadolibre } : null,
                    ripley: String((p.marketplaceIds as any)?.ripley_category_id ?? '').trim()
                        ? { id: String((p.marketplaceIds as any).ripley_category_id).trim(), path: String((p.marketplaceIds as any)?.ripley_category_path ?? '').trim() || null }
                        : null,
                    woocommerce: this.categoriaWoo(p),
                    internal: cats.interna,
                },
                channels: canalesDe(links),
                completeness: {
                    ready: missing.length === 0 && Object.values(byChannel).every((c) => c.ready),
                    missing,
                    byChannel,
                },
            };
        }
        return salida;
    }

    /** Lo que le falta a un producto para Falabella: categoría, medidas del paquete y los datos obligatorios de su categoría. */
    private async faltaEnFalabella(p: Product, categoriaId: string | null, credenciales: any): Promise<string[]> {
        const faltan: string[] = [];
        if (!categoriaId) faltan.push('categoría de Falabella');
        const a = (p.aiAttributes as any) || {};
        const mide = (p.packageWidth ?? a.packageWidth) && (p.packageLength ?? a.packageLength) && (p.packageHeight ?? a.packageHeight) && (p.packageWeight ?? a.packageWeight);
        if (!mide) faltan.push('medidas y peso del paquete');
        if (!categoriaId || !mide) return faltan;

        // Con categoría y medidas, las mismas reglas con las que se publica dicen qué datos de la categoría faltan.
        const definiciones = credenciales ? await this.falabellaApi.getCategoryAttributes(credenciales, categoriaId).catch(() => null) : null;
        if (!definiciones) return faltan;
        const resultado = this.sync.toFalabellaInput(p, 'active', definiciones);
        if (!('reason' in resultado)) return faltan;
        const detalle = resultado.reason.match(/en Falabella: (.+)$/);
        if (detalle) faltan.push(...detalle[1].split(', ').map((x) => x.trim()).filter(Boolean));
        else if (!/^no tiene precio/.test(resultado.reason)) faltan.push(resultado.reason);
        return faltan;
    }
}
