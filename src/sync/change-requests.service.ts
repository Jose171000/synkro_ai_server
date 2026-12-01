import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Brackets, In, IsNull, MoreThan, Not, Repository } from 'typeorm';
import { Product } from '../products/entities/product.entity';
import { User } from '../users/entities/user.entity';
import { Store } from '../stores/entities/store.entity';
import { ChangeRequestStatus, SyncChangeRequest } from './entities/sync-change-request.entity';
import { MarketplaceConnection } from './entities/marketplace-connection.entity';
import { ListingLink } from './entities/listing-link.entity';
import { descuentoDeValor, valorDeDescuento } from './ripley/ripley-oferta';
import { esRechazo } from './meli/descuento-meli';

/** Cuántas pendientes y cuántas ya resueltas devuelve la lista. */
const MAX_PENDIENTES = 2000;
const MAX_HISTORIAL = 200;

const ESTADOS: ChangeRequestStatus[] = ['pending', 'approved', 'rejected', 'sent', 'error', 'skipped'];

/**
 * El descuento general de un producto (el de «Precios») viaja en la solicitud con la marca «|g» al final: al aprobarlo se guarda en el
 * producto. Sin la marca es el descuento propio de una cuenta. Ejemplos: «70|2026-08-02|2026-12-01|g», «quitar|g».
 */
export const conMarcaGeneral = (valor: string): string => `${valor}|g`;
export function sinMarcaGeneral(valor: string): { valor: string; general: boolean } {
    const t = String(valor ?? '').trim();
    return t.endsWith('|g') ? { valor: t.slice(0, -2), general: true } : { valor: t, general: false };
}

/** Lo que hace falta para publicar al aprobar una solicitud de publicar (lo pone quien llama: evita una dependencia circular). */
export type Publicador = (scope: ChangeScope, productId: string, connectionId: string) => Promise<{ encoladas: unknown[]; omitidas: { motivo: string }[]; message: string }>;

/** Quién actúa y en qué tienda. */
export interface ChangeScope {
    userId: string;
    storeId: string;
}

/**
 * Cola de aprobación de cambios de precio y stock.
 *
 * Con el modo revisión de la tienda encendido, editar el inventario no llega
 * al canal: queda aquí como solicitud pendiente. Aprobarla aplica el valor al
 * producto y encola el mismo job de inventario de siempre, así que el envío
 * real sigue teniendo un solo camino. Cada solicitud apunta a UNA cuenta del
 * canal, porque una tienda puede tener varias del mismo marketplace.
 */
@Injectable()
export class ChangeRequestsService {
    constructor(
        @InjectRepository(SyncChangeRequest)
        private readonly repository: Repository<SyncChangeRequest>,
        @InjectRepository(Product)
        private readonly productRepository: Repository<Product>,
        @InjectRepository(Store)
        private readonly storeRepository: Repository<Store>,
        @InjectQueue('marketplace-sync-queue')
        private readonly syncQueue: Queue,
        // Solo lo usa la aprobación de un descuento de Falabella (se guarda en la publicación de esa cuenta).
        @InjectRepository(ListingLink)
        private readonly listingLinkRepository?: Repository<ListingLink>,
    ) { }

    async isReviewMode(storeId: string): Promise<boolean> {
        const store = await this.storeRepository.findOne({ where: { id: storeId }, select: { id: true, syncReviewMode: true } });
        // Ante la duda se revisa: es el lado seguro.
        return store?.syncReviewMode ?? true;
    }

    async setReviewMode(storeId: string, enabled: boolean) {
        await this.storeRepository.update({ id: storeId }, { syncReviewMode: enabled });
        return { reviewMode: enabled };
    }

    /**
     * Deja los cambios de un producto esperando aprobación: una solicitud por
     * cuenta y por campo que realmente cambie. Si ya había una pendiente para
     * lo mismo, se reemplaza: solo importa la última intención del usuario.
     */
    async createFromInventory(
        scope: ChangeScope,
        product: Product,
        dto: { stock?: number; price?: number },
        targets: { marketplace: string; connectionId: string }[],
    ): Promise<SyncChangeRequest[]> {
        const cambios: { field: 'price' | 'stock'; previous: string; next: string }[] = [];
        if (dto.price !== undefined && Number(dto.price) !== Number(product.price)) {
            cambios.push({ field: 'price', previous: String(product.price), next: String(dto.price) });
        }
        if (dto.stock !== undefined && dto.stock !== product.stock) {
            cambios.push({ field: 'stock', previous: String(product.stock), next: String(dto.stock) });
        }

        const creadas: SyncChangeRequest[] = [];
        for (const target of targets) {
            for (const cambio of cambios) {
                await this.repository.update(
                    {
                        product: { id: product.id },
                        connection: { id: target.connectionId },
                        field: cambio.field,
                        status: 'pending',
                    },
                    { status: 'rejected', resultMessage: 'Reemplazada por un cambio más reciente.', resolvedAt: new Date() },
                );
                creadas.push(await this.repository.save(this.repository.create({
                    product: { id: product.id } as Product,
                    store: { id: scope.storeId } as Store,
                    connection: { id: target.connectionId } as MarketplaceConnection,
                    marketplace: target.marketplace,
                    field: cambio.field,
                    previousValue: cambio.previous,
                    newValue: cambio.next,
                    status: 'pending',
                    requestedBy: { id: scope.userId } as User,
                })));
            }
        }
        return creadas;
    }

    /**
     * Reenviar a UNA cuenta el stock que Synkro tiene, porque el canal quedó con otro número. Con el modo revisión encendido es una
     * solicitud más (el valor ya está en el producto: aprobarla solo lo manda). Reemplaza a una pendiente anterior de lo mismo.
     */
    async createStockResend(scope: ChangeScope, product: Product, target: { marketplace: string; connectionId: string; channelStock: number | null }): Promise<SyncChangeRequest> {
        return this.createResend(scope, product, 'stock', target, target.channelStock, String(product.stock));
    }

    /** Lo mismo para el precio: el valor ya está en el producto, aprobarla solo lo manda a esa cuenta. */
    async createPriceResend(scope: ChangeScope, product: Product, target: { marketplace: string; connectionId: string; channelPrice: number | null }): Promise<SyncChangeRequest> {
        return this.createResend(scope, product, 'price', target, target.channelPrice, String(product.price));
    }

    /**
     * Un descuento para UNA cuenta (hoy, Ripley). Espera aprobación como cualquier cambio de precio. Aprobarla no toca el producto:
     * solo manda el descuento a esa cuenta. Reemplaza a otra pendiente de lo mismo.
     */
    async createPromoRequest(scope: ChangeScope, product: Product, target: { marketplace: string; connectionId: string; previous: string; next: string }): Promise<SyncChangeRequest> {
        await this.repository.update(
            { product: { id: product.id }, connection: { id: target.connectionId }, field: 'promo', status: 'pending' },
            { status: 'rejected', resultMessage: 'Reemplazada por un cambio más reciente.', resolvedAt: new Date() },
        );
        return this.repository.save(this.repository.create({
            product: { id: product.id } as Product,
            store: { id: scope.storeId } as Store,
            connection: { id: target.connectionId } as MarketplaceConnection,
            marketplace: target.marketplace,
            field: 'promo',
            previousValue: target.previous,
            newValue: target.next,
            status: 'pending',
            requestedBy: { id: scope.userId } as User,
        }));
    }

    private async createResend(
        scope: ChangeScope,
        product: Product,
        field: 'stock' | 'price',
        target: { marketplace: string; connectionId: string },
        channelValue: number | null,
        newValue: string,
    ): Promise<SyncChangeRequest> {
        await this.repository.update(
            { product: { id: product.id }, connection: { id: target.connectionId }, field, status: 'pending' },
            { status: 'rejected', resultMessage: 'Reemplazada por un cambio más reciente.', resolvedAt: new Date() },
        );
        return this.repository.save(this.repository.create({
            product: { id: product.id } as Product,
            store: { id: scope.storeId } as Store,
            connection: { id: target.connectionId } as MarketplaceConnection,
            marketplace: target.marketplace,
            field,
            previousValue: channelValue == null ? '' : String(channelValue),
            newValue,
            status: 'pending',
            requestedBy: { id: scope.userId } as User,
        }));
    }

    /**
     * Las solicitudes que ya están en camino: pendientes de aprobar o aprobadas hace poco y todavía sin resultado. La conciliación
     * no avisa de una diferencia que alguien ya está resolviendo. Clave: «productoId|cuentaId|campo».
     */
    async enCamino(): Promise<Set<string>> {
        const haceSeisHoras = new Date(Date.now() - 6 * 3600_000);
        const lista = await this.repository.find({
            where: [{ status: 'pending' }, { status: 'approved', createdAt: MoreThan(haceSeisHoras) }],
            relations: { product: true, connection: true },
        });
        return new Set(lista.filter((r) => r.product?.id && r.connection?.id).map((r) => `${r.product.id}|${r.connection!.id}|${r.field}`));
    }

    /**
     * Las solicitudes de la tienda. Las anteriores a las tiendas no tienen
     * tienda asignada: se muestran a quien las pidió, para no perderlas.
     */
    async list(scope: ChangeScope, status?: string) {
        if (status && !ESTADOS.includes(status as ChangeRequestStatus)) {
            throw new BadRequestException(`Estado inválido. Usa uno de: ${ESTADOS.join(', ')}.`);
        }
        const buscar = (estado: object, take: number) => this.repository.find({
            where: [
                { store: { id: scope.storeId }, ...estado },
                { store: IsNull(), requestedBy: { id: scope.userId }, ...estado },
            ],
            // El grupo del producto permite mostrar «Sandalias… · 20 variantes» en vez de 20 filas sueltas.
            relations: { product: { group: true }, connection: true },
            order: { createdAt: 'DESC' },
            take,
        });
        if (status) return buscar({ status: status as ChangeRequestStatus }, status === 'pending' ? MAX_PENDIENTES : MAX_HISTORIAL);
        // Todas las pendientes, aunque sean muchas (una edición masiva crea cientos): si solo se trajeran las 200 más recientes en total,
        // las pendientes más antiguas quedaban ocultas y no se podían aprobar. El historial sí se limita a las más recientes.
        const [pendientes, resueltas] = await Promise.all([buscar({ status: 'pending' }, MAX_PENDIENTES), buscar({ status: Not('pending') }, MAX_HISTORIAL)]);
        return [...pendientes, ...resueltas].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    }

    /**
     * El historial (lo ya resuelto) con páginas, filtro por estado o campo y búsqueda por SKU o nombre del producto.
     * La lista de `list` solo trae las 200 últimas; esto permite llegar a todas.
     */
    async history(scope: ChangeScope, opts: { page?: number; limit?: number; status?: string; field?: string; q?: string } = {}) {
        const resueltos: string[] = ESTADOS.filter((e) => e !== 'pending');
        if (opts.status && !resueltos.includes(opts.status)) {
            throw new BadRequestException(`Estado inválido. Usa uno de: ${resueltos.join(', ')}.`);
        }
        if (opts.field && !['price', 'stock', 'promo', 'publish'].includes(opts.field)) {
            throw new BadRequestException('Campo inválido. Usa price, stock, promo o publish.');
        }
        const limit = Math.min(Math.max(Math.trunc(Number(opts.limit)) || 50, 1), 200);
        const page = Math.max(Math.trunc(Number(opts.page)) || 1, 1);

        const qb = this.repository.createQueryBuilder('r')
            .leftJoinAndSelect('r.product', 'p')
            .leftJoinAndSelect('p.group', 'g')
            .leftJoinAndSelect('r.connection', 'c')
            .where(new Brackets((b) => b
                .where('r."storeId" = :storeId', { storeId: scope.storeId })
                .orWhere('(r."storeId" IS NULL AND r."requestedById" = :userId)', { userId: scope.userId })))
            .andWhere(opts.status ? 'r.status = :status' : "r.status <> 'pending'", opts.status ? { status: opts.status } : {});
        if (opts.field) qb.andWhere('r.field = :field', { field: opts.field });
        const texto = (opts.q ?? '').trim();
        if (texto) {
            // Los comodines de LIKE que escriba el usuario se toman como texto.
            const patron = `%${texto.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
            qb.andWhere('(p.sku ILIKE :q OR p.name ILIKE :q)', { q: patron });
        }
        const [data, total] = await qb.orderBy('r.createdAt', 'DESC').skip((page - 1) * limit).take(limit).getManyAndCount();
        return { data, total, page, limit, totalPages: Math.max(Math.ceil(total / limit), 1) };
    }

    /**
     * Aprueba varias solicitudes de una vez (un grupo de variantes, o todas las pendientes). Cada una sigue las reglas de siempre;
     * una que ya estaba resuelta o falla no frena a las demás.
     */
    async approveMany(ids: string[], scope: ChangeScope) {
        const unicos = [...new Set(ids)];
        const r = { aprobadas: 0, omitidas: [] as { id: string; motivo: string }[] };
        // Publicar en un canal real nunca se aprueba «en tanda»: una por una, para no publicar sin querer al aprobar precios.
        const deTanda = new Set<string>();
        if (unicos.length > 1) {
            const deLaTanda = await this.repository.find({ where: { id: In(unicos), field: 'publish' }, select: { id: true } });
            for (const x of deLaTanda) deTanda.add(x.id);
        }
        for (const id of unicos) {
            if (deTanda.has(id)) { r.omitidas.push({ id, motivo: 'Las solicitudes de publicar se aprueban una por una.' }); continue; }
            try {
                await this.approve(id, scope);
                r.aprobadas++;
            } catch (error: any) {
                r.omitidas.push({ id, motivo: String(error?.message ?? 'No se pudo aprobar.').slice(0, 200) });
            }
        }
        return r;
    }

    async rejectMany(ids: string[], scope: ChangeScope, reason?: string) {
        const unicos = [...new Set(ids)];
        const r = { rechazadas: 0, omitidas: [] as { id: string; motivo: string }[] };
        for (const id of unicos) {
            try {
                await this.reject(id, scope, reason);
                r.rechazadas++;
            } catch (error: any) {
                r.omitidas.push({ id, motivo: String(error?.message ?? 'No se pudo rechazar.').slice(0, 200) });
            }
        }
        return r;
    }

    /**
     * Pedir que se publique un producto (o su grupo de variantes) en UNA cuenta. No envía nada: espera a que una persona la
     * apruebe. Reemplaza a otra pendiente de lo mismo.
     */
    async createPublishRequest(scope: ChangeScope, productId: string, target: { marketplace: string; connectionId: string }): Promise<SyncChangeRequest> {
        await this.repository.update(
            { product: { id: productId }, connection: { id: target.connectionId }, field: 'publish', status: 'pending' },
            { status: 'rejected', resultMessage: 'Reemplazada por un cambio más reciente.', resolvedAt: new Date() },
        );
        return this.repository.save(this.repository.create({
            product: { id: productId } as Product,
            store: { id: scope.storeId } as Store,
            connection: { id: target.connectionId } as MarketplaceConnection,
            marketplace: target.marketplace,
            field: 'publish',
            previousValue: null,
            newValue: 'publicar',
            status: 'pending',
            requestedBy: { id: scope.userId } as User,
        }));
    }

    /**
     * Aprobar una solicitud de publicar: se vuelve a comprobar que el producto siga listo y se publica por el mismo camino de la
     * publicación masiva (que además respeta los interruptores de Ripley). Si no se puede, la solicitud queda con error y el motivo.
     */
    private async aprobarPublicacion(request: SyncChangeRequest, scope: ChangeScope, publicar?: Publicador) {
        const fallar = async (motivo: string): Promise<never> => {
            await this.finish(request.id, 'error', motivo.slice(0, 300));
            throw new BadRequestException(motivo);
        };
        if (!publicar) return fallar('Esta solicitud de publicar no se puede aprobar por esta vía.');
        const connectionId = request.connection?.id;
        if (!connectionId) return fallar('La cuenta del canal ya no existe.');
        let r: Awaited<ReturnType<Publicador>>;
        try {
            r = await publicar(scope, request.product.id, connectionId);
        } catch (error: any) {
            return fallar(String(error?.response?.message ?? error?.message ?? 'No se pudo publicar.'));
        }
        if (!r.encoladas.length) return fallar(`No se publicó: ${r.omitidas.map((o) => o.motivo).join(' ')}`);
        await this.repository.update({ id: request.id }, { resultMessage: 'Publicación en marcha: mira el avance en el estado de la publicación.', resolvedAt: new Date() });
        return { id: request.id, status: 'approved', message: r.message };
    }

    private async findInStore(id: string, scope: ChangeScope): Promise<SyncChangeRequest> {
        const request = await this.repository.findOne({
            where: [
                { id, store: { id: scope.storeId } },
                { id, store: IsNull(), requestedBy: { id: scope.userId } },
            ],
            relations: { product: true, connection: true },
        });
        if (!request) throw new NotFoundException('Solicitud de cambio no encontrada');
        return request;
    }

    /** Aplica el cambio al producto y lo manda a la cuenta del canal. */
    async approve(id: string, scope: ChangeScope, publicar?: Publicador) {
        const request = await this.findInStore(id, scope);

        // La transición pendiente → aprobada es atómica: dos clics seguidos
        // no pueden encolar el mismo envío dos veces.
        const claimed = await this.repository.update({ id, status: 'pending' }, { status: 'approved' });
        if (!claimed.affected) {
            throw new BadRequestException(`La solicitud ya fue resuelta (${request.status}).`);
        }

        const product = await this.productRepository.findOne({ where: { id: request.product.id } });
        if (!product) {
            await this.finish(id, 'error', 'El producto ya no existe.');
            throw new NotFoundException('Producto no encontrado');
        }

        if (request.field === 'publish') return this.aprobarPublicacion(request, scope, publicar);

        // Un descuento por canal no cambia el producto: solo se manda a esa cuenta (el general de Falabella sí se guarda en el producto).
        const { valor: valorDescuento, general } = sinMarcaGeneral(request.newValue);
        const descuento = request.field === 'promo' ? descuentoDeValor(valorDescuento) : null;
        if (request.field === 'promo' && !descuento) {
            await this.finish(id, 'error', 'El descuento de la solicitud no es válido.');
            throw new BadRequestException('El descuento de la solicitud no es válido.');
        }
        // Falabella, Mercado Libre y WooCommerce: lo aprobado vale SOLO para la cuenta de la solicitud (queda en su publicación), así que
        // aprobar un canal no manda el descuento a los demás: cada cuenta pide su propia aprobación.
        if (request.field === 'promo' && ['falabella', 'mercadolibre', 'woocommerce'].includes(request.marketplace)) {
            const quitado = await this.aplicarDescuentoDeFalabella(request, product, descuento!, general);
            // Quitar un descuento no se manda a Falabella: lo conserva hasta que se quita en su Seller Center.
            if (quitado && request.marketplace === 'falabella') {
                const aviso = 'Descuento quitado de Synkro. Si ya estaba en Falabella, quítalo también desde el Seller Center.';
                await this.markSkipped(id, aviso);
                return { id, status: 'approved', message: aviso };
            }
        }
        if (request.field === 'price') {
            product.price = Number(request.newValue) as any;
            await this.productRepository.save(product);
        } else if (request.field === 'stock') {
            product.stock = Number(request.newValue);
            await this.productRepository.save(product);
        }

        // Falabella admite pocos feeds seguidos (rechaza el resto con un 429): sus aprobaciones se juntan y se mandan por lotes.
        if (request.marketplace === 'falabella' && request.connection?.id) {
            await this.programarLoteFalabella(request.connection.id);
            return { id, status: 'approved', message: 'Aprobado. Se enviará a falabella junto con las demás aprobaciones.' };
        }
        // Ripley manda un solo campo a la vez: la solicitud dice cuál (los demás canales mandan los dos como siempre).
        await this.syncQueue.add('inventory', {
            productId: product.id,
            userId: scope.userId,
            marketplace: request.marketplace,
            connectionId: request.connection?.id,
            changeRequestId: id,
            conPrecio: request.field === 'price',
            conStock: request.field === 'stock',
            ...(descuento ? { conDescuento: true, descuento } : {}),
        });

        return { id, status: 'approved', message: `Aprobado. Enviando ${request.field} a ${request.marketplace}.` };
    }

    /**
     * Guarda un descuento aprobado: el general (solo Falabella, antiguo), en el producto; el de una cuenta (Falabella, Mercado Libre o
     * WooCommerce), en la publicación de esa cuenta.
     * Devuelve true si era quitarlo (no hay nada que mandar al canal).
     */
    private async aplicarDescuentoDeFalabella(request: SyncChangeRequest, product: Product, descuento: { precio: number | null; desde?: string | null; hasta?: string | null }, general: boolean): Promise<boolean> {
        const quitar = descuento.precio === null;
        const precio = quitar ? null : descuento.precio;
        const desde = quitar ? null : descuento.desde || null;
        const hasta = quitar ? null : descuento.hasta || null;
        if (general) {
            product.salePrice = precio as any;
            product.saleStartDate = desde as any;
            product.saleEndDate = hasta as any;
            await this.productRepository.save(product);
            // Retirar el descuento general también limpia el de esta cuenta de Mercado Libre o WooCommerce (el de Falabella lo conserva el Seller Center).
            if (quitar && request.marketplace !== 'falabella' && request.connection?.id && this.listingLinkRepository) {
                const propio = await this.listingLinkRepository.findOne({ where: { product: { id: product.id }, connection: { id: request.connection.id } } });
                if (propio) {
                    propio.salePriceOverride = null as any;
                    propio.saleStartOverride = null as any;
                    propio.saleEndOverride = null as any;
                    await this.listingLinkRepository.save(propio);
                }
            }
            return quitar;
        }
        const enlace = request.connection?.id && this.listingLinkRepository
            ? await this.listingLinkRepository.findOne({ where: { product: { id: product.id }, connection: { id: request.connection.id } } })
            : null;
        if (!enlace) {
            await this.finish(request.id, 'error', 'No se encontró la publicación de esa cuenta.');
            throw new NotFoundException('No se encontró la publicación de esa cuenta.');
        }
        enlace.salePriceOverride = precio as any;
        enlace.saleStartOverride = desde as any;
        enlace.saleEndOverride = hasta as any;
        // Lo aprobó una persona: un rechazo anterior no impide volver a intentarlo.
        if (esRechazo(enlace.lastPromoSynced)) enlace.lastPromoSynced = null as any;
        await this.listingLinkRepository!.save(enlace);
        return quitar;
    }

    async reject(id: string, scope: ChangeScope, reason?: string) {
        await this.findInStore(id, scope);
        const result = await this.repository.update(
            { id, status: 'pending' },
            { status: 'rejected', resultMessage: reason?.trim() || null, resolvedAt: new Date() },
        );
        if (!result.affected) throw new BadRequestException('La solicitud ya fue resuelta.');
        return { id, status: 'rejected' };
    }

    /** Espera entre un lote a Falabella y el siguiente: Falabella admite pocos feeds seguidos. */
    static readonly ESPERA_ENTRE_LOTES_FALABELLA_MS = 130_000;

    /** Cuántos productos van en cada lote a Falabella. */
    static readonly PRODUCTOS_POR_LOTE_FALABELLA = 100;

    /**
     * Pide que se mande el próximo lote a Falabella de esa cuenta. Varias aprobaciones seguidas comparten un solo aviso
     * (mismo jobId mientras espera), y el lote toma todo lo aprobado hasta ese momento.
     */
    async programarLoteFalabella(connectionId: string, retrasoMs = 20_000, unico = false) {
        await this.syncQueue.add('falabella-lote', { connectionId }, {
            delay: retrasoMs,
            jobId: unico ? `falabella-lote-${connectionId}-${Date.now()}` : `falabella-lote-${connectionId}-espera`,
            removeOnComplete: true,
            removeOnFail: 50,
        });
    }

    /** Las solicitudes de Falabella ya aprobadas de esa cuenta que todavía no se mandaron (las más antiguas primero). */
    async aprobadasDeFalabella(connectionId: string, maxProductos = ChangeRequestsService.PRODUCTOS_POR_LOTE_FALABELLA): Promise<SyncChangeRequest[]> {
        const todas = await this.repository.find({
            where: { marketplace: 'falabella', status: 'approved', connection: { id: connectionId } },
            relations: { product: true },
            order: { createdAt: 'ASC' },
            take: maxProductos * 4,
        });
        const productos = new Set<string>();
        const elegidas: SyncChangeRequest[] = [];
        for (const r of todas) {
            if (!r.product?.id) continue;
            if (!productos.has(r.product.id) && productos.size >= maxProductos) continue;
            productos.add(r.product.id);
            elegidas.push(r);
        }
        return elegidas;
    }

    /** ¿Quedan solicitudes de Falabella aprobadas esperando su lote? */
    async hayAprobadasDeFalabella(connectionId: string): Promise<boolean> {
        return (await this.repository.count({ where: { marketplace: 'falabella', status: 'approved', connection: { id: connectionId } } })) > 0;
    }

    /**
     * Las solicitudes que Falabella rechazó por pedir esperar («429 Too many attempts») vuelven a aprobadas y se mandan
     * por lotes. Las demás con error se dejan como están: tienen otro motivo.
     */
    async reintentarLimitadasDeFalabella(scope: ChangeScope) {
        const fallidas = await this.repository.find({
            where: [
                { marketplace: 'falabella', status: 'error', store: { id: scope.storeId } },
                { marketplace: 'falabella', status: 'error', store: IsNull(), requestedBy: { id: scope.userId } },
            ],
            relations: { connection: true },
            take: 2000,
        });
        const limitadas = fallidas.filter((r) => /429|too many attempts/i.test(r.resultMessage ?? '') && r.connection?.id);
        if (!limitadas.length) return { reintentadas: 0 };
        await this.repository.update({ id: In(limitadas.map((r) => r.id)) }, { status: 'approved', resultMessage: null, resolvedAt: null as any });
        for (const c of new Set(limitadas.map((r) => r.connection!.id))) await this.programarLoteFalabella(c);
        return { reintentadas: limitadas.length };
    }

    /** Tope de envíos que se rehacen de una vez. */
    static readonly MAX_REENVIOS_DE_ERRORES = 200;

    /**
     * Vuelve a mandar lo que terminó con error (una fila, o todos los que coinciden con los filtros del historial). Se manda el valor
     * que Synkro tiene AHORA, nunca el de la solicitud antigua, y una sola vez por producto, cuenta y campo. Lo que ya salió bien o
     * está en camino se omite. Con el modo revisión quedan pendientes de aprobar; sin él se aprueban y envían de una.
     */
    async reenviarErrores(scope: ChangeScope, filtro: { ids?: string[]; field?: string; q?: string } = {}) {
        const qb = this.repository.createQueryBuilder('r')
            .leftJoinAndSelect('r.product', 'p')
            .leftJoinAndSelect('r.connection', 'c')
            .where(new Brackets((b) => b
                .where('r."storeId" = :storeId', { storeId: scope.storeId })
                .orWhere('(r."storeId" IS NULL AND r."requestedById" = :userId)', { userId: scope.userId })))
            .andWhere("r.status = 'error'")
            // Una publicación que falló no se repite sola: se vuelve a pedir y se aprueba de nuevo.
            .andWhere("r.field <> 'publish'");
        if (filtro.ids?.length) qb.andWhere('r.id IN (:...ids)', { ids: filtro.ids });
        if (filtro.field) qb.andWhere('r.field = :field', { field: filtro.field });
        const texto = (filtro.q ?? '').trim();
        if (texto) qb.andWhere('(p.sku ILIKE :q OR p.name ILIKE :q)', { q: `%${texto.replace(/[\\%_]/g, (c) => '\\' + c)}%` });
        const errores = await qb.orderBy('r.createdAt', 'DESC').take(2000).getMany();

        const clave = (r: SyncChangeRequest) => `${r.product?.id}|${r.connection?.id}|${r.field}`;
        const omitidas: { sku: string; motivo: string }[] = [];
        const porEnviar = new Map<string, SyncChangeRequest>();
        for (const r of errores) {
            if (!r.product?.id || !r.connection?.id) { omitidas.push({ sku: r.product?.sku ?? '—', motivo: 'El producto o la cuenta del canal ya no existe.' }); continue; }
            if (!porEnviar.has(clave(r))) porEnviar.set(clave(r), r);
        }

        // Lo último que se pidió de cada producto, cuenta y campo: si fue posterior y salió bien (o va en camino), no se repite.
        const productIds = [...new Set([...porEnviar.values()].map((r) => r.product.id))];
        const todas = productIds.length
            ? await this.repository.find({ where: { product: { id: In(productIds) } }, relations: { product: true, connection: true }, order: { createdAt: 'DESC' } })
            : [];
        const ultima = new Map<string, SyncChangeRequest>();
        for (const r of todas) if (!ultima.has(clave(r))) ultima.set(clave(r), r);
        for (const [k, r] of porEnviar) {
            const despues = ultima.get(k);
            if (!despues || despues.id === r.id || !(despues.createdAt > r.createdAt)) continue;
            if (['sent', 'pending', 'approved', 'skipped'].includes(despues.status)) {
                porEnviar.delete(k);
                omitidas.push({ sku: r.product.sku, motivo: despues.status === 'sent' ? 'Ya se envió después.' : 'Ya hay un envío posterior.' });
            }
        }

        const revision = await this.isReviewMode(scope.storeId);
        const elegidas = [...porEnviar.values()].slice(0, ChangeRequestsService.MAX_REENVIOS_DE_ERRORES);
        let reenviadas = 0;
        for (const error of elegidas) {
            try {
                const actual = await this.valorActual(error);
                if (actual === null) { omitidas.push({ sku: error.product.sku, motivo: 'Synkro ya no tiene un valor para enviar.' }); continue; }
                const destino = { marketplace: error.marketplace, connectionId: error.connection!.id };
                const creada = error.field === 'promo'
                    ? await this.createPromoRequest(scope, error.product, { ...destino, previous: error.previousValue ?? '', next: actual })
                    : await this.createResend(scope, error.product, error.field as 'stock' | 'price', destino, error.previousValue === '' ? null : Number(error.previousValue), actual);
                if (!revision) await this.approve(creada.id, scope);
                reenviadas++;
            } catch (e: any) {
                omitidas.push({ sku: error.product.sku, motivo: String(e?.message ?? 'No se pudo reenviar.').slice(0, 200) });
            }
        }
        return { reenviadas, enRevision: revision, omitidas, restantes: porEnviar.size - elegidas.length };
    }

    /** Lo que hoy habría que mandar para esa solicitud; null si ya no hay nada. */
    private async valorActual(error: SyncChangeRequest): Promise<string | null> {
        const producto = error.product;
        if (error.field === 'stock') return producto.stock === null || producto.stock === undefined ? null : String(producto.stock);
        if (error.field === 'price') return producto.price === null || producto.price === undefined ? null : String(producto.price);

        const { valor, general } = sinMarcaGeneral(error.newValue);
        const enlace = general ? null : await this.listingLinkRepository?.findOne({ where: { product: { id: producto.id }, connection: { id: error.connection!.id } } });
        const precio = general ? producto.salePrice : enlace?.salePriceOverride;
        const dia = (v: unknown) => (v ? new Date(v as any).toISOString().slice(0, 10) : null);
        const marca = (texto: string) => (general ? conMarcaGeneral(texto) : texto);
        // Sin descuento hoy: solo tiene sentido si lo que falló fue justamente quitarlo.
        if (precio === null || precio === undefined) return descuentoDeValor(valor)?.precio === null ? marca('quitar') : null;
        return marca(valorDeDescuento({
            precio: Number(precio),
            desde: dia(general ? producto.saleStartDate : enlace?.saleStartOverride),
            hasta: dia(general ? producto.saleEndDate : enlace?.saleEndOverride),
        }));
    }

    /** Lo llama el worker cuando el canal responde: cierra la solicitud. */
    async markResult(id: string, ok: boolean, message?: string) {
        await this.finish(id, ok ? 'sent' : 'error', ok ? null : message ?? 'Error desconocido');
    }

    /** El canal no recibió el cambio a propósito: la solicitud queda como «No enviado» con el motivo, nunca como «Enviado». */
    async markSkipped(id: string, message: string) {
        await this.finish(id, 'skipped', message);
    }

    private async finish(id: string, status: 'sent' | 'error' | 'skipped', message: string | null) {
        await this.repository.update({ id }, { status, resultMessage: message, resolvedAt: new Date() });
    }
}
