import { CategoriasBloqueadasService, sinCategoriaNoHabilitada } from '../categories/categorias-bloqueadas.service';
import { AvisoDeCuentaCaida } from './aviso-cuenta-caida';
import { MAX_DESCRIPCION_CORTA } from './ripley/ripley-publicacion';
import { BLOQUEO_MELI, explicarBloqueoMeli } from './meli/moderacion-meli';
import { modeloParaMeli } from './meli/modelo-meli';
import { BadRequestException, ConflictException, HttpException, HttpStatus, Inject, Injectable, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { planearGruposDeMeli } from './meli/variantes-meli';
import { DescuentoPedido, skuPermitidoParaRipley, valorDeDescuento } from './ripley/ripley-oferta';
import { conMarcaGeneral } from './change-requests.service';
import { Diferencia, contarPasadas, debeAvisar, diferenciasDe, firmaDe, resumenDeAviso } from './conciliacion';
import { conUnidadMeli, medidaInvalidaMeli } from './meli/unidades-meli';
import { atributosRechazadosPorMeli, sinAtributosRechazados } from './meli/atributos-rechazados';
import { esRechazo, maxDiasPromoMeli, planDeDescuentoMeli, precioDeLaPromocionActiva, promosMeliActivas, rechazoDe } from './meli/descuento-meli';
import { calcularDescuento, hoyEnLima } from './descuento-general';
import { atributosConVariante, nombreDeFamilia, tituloDeVariante } from '../products/titulos-de-variante';
import { etiquetaDe } from '../products/variantes';
import { EjeSynkro, revisarCompatibilidad } from '../products/compatibilidad-variantes';
import { valorConAjuste } from '../products/ajustes-de-canal';
import { mencionaOtroCanal } from '../ai/otro-canal';
import { estadoDeCategoriaDeGrupo, planDeUnificacion } from './falabella/categoria-de-grupo';
import { categoriasElegidas } from '../ai/categorias-elegidas';
import { ESPERA_ENTRE_REENVIOS_MS, MAX_PRODUCTOS_POR_PETICION, anotarReenvio, decidirAutoReenvio, decidirReenvio, segundosParaOtraPeticion } from './falabella/control-de-reenvio-de-fotos';
import { fusionarAtributos } from './falabella/fusionar-atributos';
import { descripcionDeTexto, descripcionParaActualizar } from './meli/descripcion-meli';
import { aplicarContenidoImportado, contenidoDeFichaFalabella, contenidoDeItemMeli, resumenDeContenido } from './contenido-importado';
import { planearFamiliasDeMeli } from './meli/familias-meli';
import { claveDeFilaMeli, detectarDuplicados, DuplicadoMeli } from './meli/duplicados-meli';
import { Between, In, IsNull, MoreThan, Not, Repository } from 'typeorm';
import { GrupoSinResolver, nombreDelGrupo, PlanDeGrupo, planearGruposDeFalabella } from './falabella/variantes-falabella';
import { familiasPorPagina, planearGrupoDesdePagina, skuComparable, VarianteDePagina } from './falabella/pagina-publica';
import { FichaParaIA, PropuestaDeEjes, ProponerEjesConIA, respaldado, validarPropuestaDeIA } from './falabella/ejes-ia';
import { FalabellaPublicPageService } from './falabella-public-page.service';
import { EntradaManual, FalabellaVariantImportService, ResultadoDeAgrupar } from './falabella-variant-import.service';
import { opcionCercana } from '../common/opcion-cercana';
import { ContenidoComun, planDeContenidoComun } from '../products/contenido-de-grupo';
import { ejesQueSeparanFamilias, sufijoDeFamilia } from './falabella/falabella-fields';
import { opcionCercana as opcionCercanaDeLista } from '../common/opcion-cercana';
import { ATRIBUTOS_DE_SISTEMA, esAtributoDeSistema, atributosQueNoAplican, atributosObligatoriosAprendidos, camposDeVariacion, categoriaAdmiteVariantes, variacionPorTallaYColor, decodificarEntidades, esCampoNumerico, soloElNumero, leerAtributosVacios, claveDeAtributo, leerAtributosNoAplicables, esCategoriaEquivocada, esCategoriaNoHabilitada, AVISO_CATEGORIA_A_CAMBIAR, AVISO_CATEGORIA_EN_REVISION, leerLimitesDeLongitud, limiteDeLongitud, recortarTexto } from './falabella/falabella-fields';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module';
import { MarketplaceConnection } from './entities/marketplace-connection.entity';
import { ListingLink } from './entities/listing-link.entity';
import { MarketplaceOrder } from './entities/marketplace-order.entity';
import { SaleAlertsService } from './sale-alerts.service';
import { ventaAnteriorALaConexion } from './venta-anterior-a-la-conexion';
import { Product } from '../products/entities/product.entity';
import { MeliApiService, MeliItemPayload } from './meli/meli-api.service';
import { YavendioApiService } from './yavendio/yavendio-api.service';
import { FalabellaApiService, FalabellaCredentials, FalabellaProduct, categoriaDeFicha, imagenesDeFicha, preciosDeUnidad, unidadPrincipal } from './falabella/falabella-api.service';
import { chunkPorFamilia, fechaDeFalabella, FalabellaProductInput } from './falabella/falabella-product-xml';
import { firmaDePromo, PreciosDelEnlace, preciosParaCanal } from './precios-por-canal';
import { MarketplaceFeed } from './falabella/entities/marketplace-feed.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { FalabellaAttribute, FalabellaCategory } from './falabella/falabella-api.service';
import { UpdateInventoryDto } from './dto/update-inventory.dto';
import { ChangeRequestsService } from './change-requests.service';
import { StoresService } from '../stores/stores.service';
import { desfasePorMoneda, fechaFalabella, importeDeProductos, normalizeFalabellaOrder, normalizeMeliOrder, OrderLine } from './order-details';
import { accionDeReposicion, lineaPendienteDeResolver, lineaPorReponer } from './reposicion-de-stock';
import { costosFalabella, costosMeli } from './costos-de-venta';
import { ESTADOS_FINALES, EstadoDeVenta, estadoDeVenta, estadoDeVentaMeli, estadosDePedidoFalabella } from './estado-de-venta';
import { filasDeItemMeli, MeliListingRow, publicacionesSinSku, PublicacionSinSku } from './meli/meli-listings';
import { monedaDePais, monedaPorDefecto, resolverMoneda } from '../common/currency';

/**
 * Atributos obligatorios que ya se mandan como campos fijos del producto:
 * no hay que volver a pedirselos a quien carga el catalogo.
 */
const ATRIBUTOS_YA_CUBIERTOS = ATRIBUTOS_DE_SISTEMA;

/** Cuántas veces se pregunta por un envío de Falabella antes de darlo por perdido (~3 horas con el espaciado de retrasoDeFeed). */
const FEED_MAX_INTENTOS = 30;

/** Por debajo de estas unidades se avisa que un producto se agota. */
const LOW_STOCK_THRESHOLD = 5;

/** Cuántas cuentas del mismo canal admite una tienda. */
export const MAX_ACCOUNTS_PER_MARKETPLACE = 3;

/** Cómo quedó el stock de un producto tras una venta. */
interface StockEffect {
    productId: string;
    stockBefore: number;
    stockAfter: number;
}

/** Quién actúa y en qué tienda: todo lo que toca canales se hace dentro de una tienda. */
export interface SyncScope {
    userId: string;
    storeId: string;
}

const MARKETPLACE_NAMES: Record<string, string> = {
    mercadolibre: 'Mercado Libre',
    falabella: 'Falabella',
    yavendio: 'Yavendió',
    woocommerce: 'WooCommerce',
    shopify: 'Shopify',
    ripley: 'Ripley',
    intercorp: 'Intercorp',
};
const nombreCanal = (id: string) => MARKETPLACE_NAMES[id] ?? id;

const OAUTH_STATE_TTL_SECONDS = 600; // 10 min to complete the OAuth flow
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000; // refresh 5 min before expiry

/**
 * Lo que un canal de tienda propia (WooCommerce, Shopify) sabe hacer con una
 * cuenta. Lo registra EcommerceSyncService al arrancar; así SyncService no
 * depende de él (y no hay dependencia circular).
 */
export interface ChannelHandler {
    poll(connection: MarketplaceConnection): Promise<{ nuevos: number; revisados: number }>;
    refresh(connection: MarketplaceConnection): Promise<{ revisadas: number; actualizadas: number; ausentes: number }>;
    history(connection: MarketplaceConnection, desde: Date, hasta: Date): Promise<{ registradas: number; yaRegistradas: number; incompleto: boolean }>;
    /**
     * Devuelve {omitido} cuando el canal NO recibió el cambio a propósito (así no se anota como enviado).
     * `opciones` solo la usa Ripley, que manda un campo a la vez: sin opciones va el stock; con `conPrecio` va el precio
     * (y el stock solo si `conStock` es true).
     */
    pushInventory(productId: string, connectionId?: string, opciones?: OpcionesDeEnvio): Promise<void | { omitido: string }>;
}

export interface OpcionesDeEnvio {
    conPrecio?: boolean;
    conStock?: boolean;
    /** Ripley: mandar solo un descuento (o quitarlo con `precio: null`); el stock y el precio de lista no se tocan. */
    conDescuento?: boolean;
    descuento?: { precio: number | null; desde?: string | null; hasta?: string | null } | null;
}

const sku0 = (f: { SellerSku?: string }) => String(f.SellerSku ?? '').trim();

/** Cómo quedó el descuento al enviar a Mercado Libre: sin nada, no se pudo aplicar (`motivo`) o hay que volver a intentarlo. */
export interface ResultadoDelDescuento { motivo?: string; reintentar?: boolean }

/** Tras quitar un descuento, Mercado Libre tarda un rato en admitir el nuevo: cuánto se espera antes de cada reintento. */
export const ESPERAS_DE_DESCUENTO_MELI_MS = [60_000, 3 * 60_000, 10 * 60_000, 30 * 60_000];
const PAUSA_TRAS_QUITAR_DESCUENTO_MS = process.env.NODE_ENV === 'test' ? 0 : 5_000;

/** Lo que se muestra cuando Mercado Libre responde que la publicación no es candidata a un descuento. */
const MENSAJE_DESCUENTO_RECHAZADO_MELI = 'Descuento no aplicado en Mercado Libre: respondió que esta publicación no es candidata a descuentos (suele deberse a la reputación de la cuenta). Se vuelve a intentar en unos días.';

@Injectable()
export class SyncService implements OnModuleInit {
    private readonly channelHandlers = new Map<string, ChannelHandler>();

    registerChannel(marketplace: string, handler: ChannelHandler): void {
        this.channelHandlers.set(marketplace, handler);
    }

    hasChannel(marketplace: string): boolean {
        return this.channelHandlers.has(marketplace);
    }

    /** Canales de los que se leen ventas y publicaciones: los dos con integración propia más los registrados. */
    canalesDeVentas(): string[] {
        return ['falabella', 'mercadolibre', ...this.channelHandlers.keys()];
    }

    /** Ejecutado por la cola: envía a un canal de tienda propia el stock y precio actuales. */
    async pushInventoryToChannel(marketplace: string, productId: string, connectionId?: string, opciones?: OpcionesDeEnvio): Promise<void | { omitido: string }> {
        const handler = this.channelHandlers.get(marketplace);
        if (!handler) throw new Error(`Marketplace no soportado aún: ${marketplace}`);
        return handler.pushInventory(productId, connectionId, opciones);
    }

    /**
     * Tras descontar el stock de un producto por una venta, lo manda a todas
     * las demás cuentas donde está publicado (la de la venta ya lo descontó sola).
     */
    async propagateStock(userId: string, productId: string, exceptConnectionId: string): Promise<void> {
        const enlaces = await this.listingLinkRepository.find({
            where: { product: { id: productId }, syncStatus: In(['published', 'paused']) },
            relations: { connection: true },
        });
        for (const enlace of enlaces) {
            if (!enlace.connection || enlace.connection.id === exceptConnectionId) continue;
            await this.syncQueue.add('inventory', {
                productId,
                userId,
                marketplace: enlace.marketplace,
                connectionId: enlace.connection.id,
            });
        }
    }

    constructor(
        @InjectRepository(MarketplaceConnection)
        private readonly connectionRepository: Repository<MarketplaceConnection>,
        @InjectRepository(ListingLink)
        private readonly listingLinkRepository: Repository<ListingLink>,
        @InjectRepository(MarketplaceOrder)
        private readonly orderRepository: Repository<MarketplaceOrder>,
        @InjectRepository(MarketplaceFeed)
        private readonly feedRepository: Repository<MarketplaceFeed>,
        @InjectRepository(Product)
        private readonly productRepository: Repository<Product>,
        @InjectQueue('marketplace-sync-queue')
        private readonly syncQueue: Queue,
        @Inject(REDIS_CLIENT)
        private readonly redis: Redis,
        private readonly meliApi: MeliApiService,
        private readonly yavendioApi: YavendioApiService,
        private readonly falabellaApi: FalabellaApiService,
        private readonly notifications: NotificationsService,
        private readonly changeRequests: ChangeRequestsService,
        private readonly stores: StoresService,
        private readonly saleAlerts: SaleAlertsService,
        @Optional() private readonly variantImport?: FalabellaVariantImportService,
        @Optional() private readonly publicPage?: FalabellaPublicPageService,
        @Optional() private readonly bloqueadas?: CategoriasBloqueadasService,
    ) { }

    /**
     * Falabella no deja a la tienda usar la categoría del producto: se anota para la tienda y se le quita para que se elija otra. Si la
     * tienda ya publica en ella, no se toca nada y queda por decidir. Devuelve el aviso que verá la persona, o null si no se pudo tratar.
     */
    private async bloquearCategoriaDeTienda(product: Product, mensaje: string): Promise<string | null> {
        const categoria = this.categoriaFalabella(product);
        if (!categoria || !this.bloqueadas) return null;
        const conTienda = await this.productRepository.findOne({ where: { id: product.id }, relations: { store: true } });
        const storeId = (conTienda as any)?.store?.id;
        if (!storeId) return null;
        const resultado = await this.bloqueadas.anotarRechazo(storeId, { categoryId: String(categoria), reason: mensaje, sku: product.sku });
        if (resultado === 'por_decidir') return AVISO_CATEGORIA_EN_REVISION;
        const { atributos, ids } = sinCategoriaNoHabilitada(product, String(categoria));
        await this.productRepository.update(product.id, { aiAttributes: atributos, marketplaceIds: ids } as any);
        product.aiAttributes = atributos as any;
        product.marketplaceIds = ids as any;
        return AVISO_CATEGORIA_A_CAMBIAR;
    }

    // ─────────────────────────────────────────────────────────────
    // Cuentas de canales de una tienda
    // ─────────────────────────────────────────────────────────────

    /**
     * Busca la cuenta del canal que se está conectando o, si es nueva, la
     * prepara. Reconectar una cuenta que ya está en la tienda la actualiza;
     * una cuenta distinta del mismo canal cuenta para el límite.
     */
    async findOrCreateConnection(
        scope: SyncScope,
        marketplace: string,
        externalUserId: string,
    ): Promise<MarketplaceConnection> {
        const existing = await this.connectionRepository.findOne({
            where: { marketplace, externalUserId, store: { id: scope.storeId } },
        });
        if (existing) return existing;

        const total = await this.connectionRepository.count({
            where: { marketplace, store: { id: scope.storeId } },
        });
        if (total >= MAX_ACCOUNTS_PER_MARKETPLACE) {
            throw new BadRequestException(
                `Una tienda admite hasta ${MAX_ACCOUNTS_PER_MARKETPLACE} cuentas de ${nombreCanal(marketplace)}. ` +
                `Desconecta una para poder agregar otra.`,
            );
        }
        return this.connectionRepository.create({
            marketplace,
            externalUserId,
            store: { id: scope.storeId } as any,
            owner: { id: scope.userId } as any,
        });
    }

    /**
     * Al conectar una cuenta nueva se recuperan las publicaciones que quedaron
     * sin cuenta cuando se desconectó una anterior del mismo canal, para no
     * perder el enlace con lo que ya estaba publicado.
     */
    private async readoptOrphanLinks(scope: SyncScope, marketplace: string, connectionId: string): Promise<void> {
        const huerfanas = await this.listingLinkRepository.find({
            where: { marketplace, connection: IsNull(), product: { store: { id: scope.storeId } } },
        });
        for (const link of huerfanas) {
            link.connection = { id: connectionId } as any;
            await this.listingLinkRepository.save(link);
        }
    }

    /** Las tres filas de una cuenta nueva o recién actualizada se guardan igual. */
    async saveConnection(scope: SyncScope, connection: MarketplaceConnection, label?: string | null) {
        const isNew = !connection.id;
        if (label !== undefined && label !== null && label.trim()) connection.label = label.trim().slice(0, 60);
        const saved = await this.connectionRepository.save(connection);
        if (isNew) await this.readoptOrphanLinks(scope, saved.marketplace, saved.id);
        return saved;
    }

    // ─────────────────────────────────────────────────────────────
    // OAuth: connect a Mercado Libre seller account
    // ─────────────────────────────────────────────────────────────

    /**
     * Generates the Mercado Libre authorization URL. The random `state` is
     * stored in Redis mapped to the user AND the store, so the public callback
     * knows which store the new account belongs to (and rejects forged callbacks).
     */
    async getMeliAuthUrl(scope: SyncScope, label?: string): Promise<{ authUrl: string }> {
        this.meliApi.assertConfigured();
        const state = randomUUID();
        await this.redis.setex(
            `meli:oauth-state:${state}`,
            OAUTH_STATE_TTL_SECONDS,
            JSON.stringify({ userId: scope.userId, storeId: scope.storeId, label: label?.trim() || null }),
        );
        return { authUrl: this.meliApi.buildAuthUrl(state) };
    }

    /** Public callback: exchanges the code and persists the connection. */
    async handleMeliCallback(code: string, state: string): Promise<{ marketplace: string; nickname: string; storeId: string }> {
        if (!code || !state) {
            throw new BadRequestException('Faltan los parámetros code y state.');
        }

        const stateKey = `meli:oauth-state:${state}`;
        const raw = await this.redis.get(stateKey);
        if (!raw) {
            throw new BadRequestException('El state de OAuth es inválido o expiró. Vuelve a iniciar la conexión.');
        }
        await this.redis.del(stateKey);

        // Un state viejo guardaba solo el id del usuario: se acepta y se asigna
        // a su tienda por defecto, para no tirar conexiones a medio hacer.
        let parsed: { userId: string; storeId?: string; label?: string | null };
        try {
            parsed = JSON.parse(raw);
        } catch {
            parsed = { userId: raw };
        }
        const userId = parsed.userId;
        const storeId = parsed.storeId ?? (await this.stores.defaultStoreId(userId));
        if (!userId || !storeId) {
            throw new BadRequestException('No se pudo determinar la tienda de esta conexión.');
        }
        const scope: SyncScope = { userId, storeId };

        const tokens = await this.meliApi.exchangeCode(code);
        const profile = await this.meliApi.getMe(tokens.accessToken);

        // Upsert: reconnecting the same account overwrites its credentials
        const connection = await this.findOrCreateConnection(scope, 'mercadolibre', tokens.externalUserId);
        connection.externalNickname = profile.nickname;
        connection.accessToken = tokens.accessToken;
        connection.refreshToken = tokens.refreshToken;
        connection.expiresAt = new Date(Date.now() + tokens.expiresIn * 1000);
        connection.status = 'active';

        await this.saveConnection(scope, connection, parsed.label);
        return { marketplace: 'mercadolibre', nickname: profile.nickname, storeId };
    }

    /** Cuentas conectadas de una tienda (sin credenciales). */
    async getConnections(storeId: string) {
        const connections = await this.connectionRepository.find({
            where: { store: { id: storeId } },
            order: { createdAt: 'ASC' },
        });
        // Never expose credentials to the frontend
        return connections.map(({ accessToken, refreshToken, secrets, ...safe }) => safe);
    }

    /**
     * Desconecta una cuenta. Se acepta el id de la cuenta o, por compatibilidad,
     * el nombre del canal cuando la tienda solo tiene una de ese canal.
     */
    async disconnect(storeId: string, ref: string) {
        const porId = /^[0-9a-f-]{36}$/i.test(ref);
        let connection: MarketplaceConnection | null = null;

        if (porId) {
            connection = await this.connectionRepository.findOne({ where: { id: ref, store: { id: storeId } } });
        } else {
            const todas = await this.connectionRepository.find({ where: { marketplace: ref, store: { id: storeId } } });
            if (todas.length > 1) {
                throw new BadRequestException(
                    `Esta tienda tiene ${todas.length} cuentas de ${nombreCanal(ref)}. Indica cuál desconectar.`,
                );
            }
            connection = todas[0] ?? null;
        }
        if (!connection) {
            throw new NotFoundException('No hay una cuenta conectada con ese nombre en esta tienda.');
        }
        await this.connectionRepository.remove(connection);
        return { message: `Cuenta de ${nombreCanal(connection.marketplace)} desconectada.` };
    }

    /**
     * La cuenta a usar para un canal dentro de una tienda. Si se indica cuál,
     * se valida que sea de la tienda; si no, solo vale cuando hay una sola:
     * con varias, adivinar podría publicar en la cuenta equivocada.
     */
    async resolveConnection(storeId: string, marketplace: string, connectionId?: string): Promise<MarketplaceConnection> {
        if (connectionId) {
            const found = await this.connectionRepository.findOne({
                where: { id: connectionId, marketplace, store: { id: storeId } },
                select: { id: true },
            });
            if (!found) throw new NotFoundException(`Esa cuenta de ${nombreCanal(marketplace)} no pertenece a esta tienda.`);
            return this.getValidConnectionById(found.id);
        }

        const todas = await this.connectionRepository.find({
            where: { marketplace, store: { id: storeId }, status: 'active' },
            select: { id: true },
            order: { createdAt: 'ASC' },
        });
        if (todas.length === 0) {
            throw new BadRequestException(
                `Esta tienda no tiene una cuenta de ${nombreCanal(marketplace)} conectada. Ve a Marketplaces y conéctala primero.`,
            );
        }
        if (todas.length > 1) {
            throw new BadRequestException(
                `Esta tienda tiene ${todas.length} cuentas de ${nombreCanal(marketplace)} conectadas. Indica cuál usar.`,
            );
        }
        return this.getValidConnectionById(todas[0].id);
    }

    /**
     * Para flujos que aún llegan sin tienda (el CRM de Yavendió, jobs encolados
     * antes de este cambio): la primera cuenta activa del usuario en el canal.
     */
    private async getValidConnection(userId: string, marketplace: string): Promise<MarketplaceConnection> {
        const first = await this.connectionRepository.findOne({
            where: { marketplace, owner: { id: userId }, status: 'active' },
            select: { id: true },
            order: { createdAt: 'ASC' },
        });
        if (!first) {
            throw new BadRequestException(
                `No tienes una cuenta de ${nombreCanal(marketplace)} conectada. Ve a Marketplaces y conéctala primero.`,
            );
        }
        return this.getValidConnectionById(first.id);
    }

    /**
     * Returns the connection with a valid access token,
     * refreshing it transparently if it is about to expire.
     */
    async getValidConnectionById(connectionId: string): Promise<MarketplaceConnection> {
        const connection = await this.connectionRepository.findOne({
            where: { id: connectionId, status: 'active' },
            relations: { owner: true, store: true },
        });
        if (!connection) {
            throw new BadRequestException('Esa cuenta ya no está conectada. Ve a Marketplaces y conéctala de nuevo.');
        }
        const marketplace = connection.marketplace;
        const nombre = nombreCanal(marketplace);
        const notifyUserId = connection.owner.id;

        // Si la credencial no se pudo descifrar (clave cambiada o fila alterada)
        // llega como null: se marca la conexión como rota y se pide reconectar,
        // en lugar de intentar llamar a la API con un token vacío.
        if (!connection.accessToken) {
            // update() y no save(): guardar la entidad completa reescribiría
            // el token ilegible como NULL y perderíamos el dato cifrado.
            await this.connectionRepository.update(connection.id, { status: 'error' });
            await this.notifications.notify(notifyUserId, {
                type: 'connection',
                severity: 'error',
                title: `No se pueden leer las credenciales de ${nombre}`,
                body: 'Vuelve a conectar la cuenta desde Marketplaces para seguir publicando y recibiendo ventas.',
                marketplace,
            });
            throw new BadRequestException(
                `No se pudieron leer las credenciales guardadas de ${nombre}. Reconecta tu cuenta.`,
            );
        }

        // Solo Mercado Libre usa OAuth con tokens que caducan. Las API keys
        // (Yavendió, Falabella) no tienen expiración ni refresco: viven hasta
        // que el cliente las revoca, y por eso expiresAt puede venir vacío.
        const needsRefresh =
            marketplace === 'mercadolibre' &&
            !!connection.expiresAt &&
            connection.expiresAt.getTime() - Date.now() < TOKEN_REFRESH_MARGIN_MS;
        if (needsRefresh) {
            try {
                const tokens = await this.meliApi.refreshTokens(connection.refreshToken);
                connection.accessToken = tokens.accessToken;
                connection.refreshToken = tokens.refreshToken;
                connection.expiresAt = new Date(Date.now() + tokens.expiresIn * 1000);
                await this.connectionRepository.save(connection);
            } catch (error) {
                connection.status = 'error';
                await this.connectionRepository.save(connection);
                await this.notifications.notify(notifyUserId, {
                    type: 'connection',
                    severity: 'error',
                    title: `Se cayó la conexión con ${nombre}`,
                    body:
                        `La sesión caducó y no se pudo renovar sola. Hasta que la reconectes, ` +
                        `no se publican productos ni se registran sus ventas.`,
                    marketplace,
                });
                throw new BadRequestException(
                    `La sesión con ${nombre} expiró y no se pudo renovar. Reconecta tu cuenta.`,
                );
            }
        }

        return connection;
    }

    // ─────────────────────────────────────────────────────────────
    // Yavendió: conexión por API key
    // ─────────────────────────────────────────────────────────────

    /**
     * Conecta una cuenta de Yavendió a la tienda a partir de una API key que
     * el usuario pega. A diferencia de Mercado Libre no hay OAuth: la clave ES
     * la credencial, así que antes de guardarla se comprueba contra la API
     * pidiendo el perfil de la empresa. Así el usuario sabe al instante si
     * la clave sirve, y de paso vemos a qué cuenta pertenece.
     *
     * La clave nunca vuelve al frontend y se guarda cifrada.
     */
    async connectYavendio(
        scope: SyncScope,
        apiKey: string,
        label?: string,
    ): Promise<{ id: string; marketplace: string; nickname: string }> {
        const trimmed = (apiKey || '').trim();
        if (!trimmed) {
            throw new BadRequestException('Pega la API key de Yavendió para conectar la cuenta.');
        }

        // Si la clave no sirve, esto lanza un error explicando por qué y no
        // llegamos a guardar nada.
        const company = await this.yavendioApi.getCompany(trimmed);

        const connection = await this.findOrCreateConnection(scope, 'yavendio', String(company.id));
        connection.externalNickname = company.name;
        connection.accessToken = trimmed;
        connection.refreshToken = null as any;
        connection.expiresAt = null; // las API keys no caducan
        connection.secrets = {
            country: company.country,
            currency: company.currency,
            plan: company.planName,
            phoneNumber: company.phoneNumber,
        };
        connection.status = 'active';

        const saved = await this.saveConnection(scope, connection, label);
        return { id: saved.id, marketplace: 'yavendio', nickname: company.name };
    }

    /**
     * Devuelve la API key descifrada de Yavendió del usuario. La usa el CRM
     * para traer las conversaciones. Es interna: ningún endpoint la expone.
     */
    async getYavendioApiKey(userId: string): Promise<string> {
        const connection = await this.getValidConnection(userId, 'yavendio');
        return connection.accessToken;
    }

    // ─────────────────────────────────────────────────────────────
    // Falabella: conexión por UserID + API key
    // ─────────────────────────────────────────────────────────────

    /**
     * Conecta una cuenta del Seller Center de Falabella a la tienda. Necesita
     * dos datos: el UserID (que es el correo de la cuenta) y la API key. Los
     * dos viajan en cada petición —el correo como parámetro y la clave como
     * secreto que firma la llamada— así que el correo se guarda legible y la
     * clave cifrada.
     *
     * Antes de guardar nada se hace una consulta real: si la firma o la clave
     * están mal, Falabella rechaza todo por igual y es mejor que el usuario se
     * entere aquí y no cuando intente publicar.
     */
    async connectFalabella(
        scope: SyncScope,
        credentials: FalabellaCredentials & { country?: string; label?: string },
    ): Promise<{ id: string; marketplace: string; nickname: string; currency: string }> {
        const userId = (credentials.userId || '').trim();
        const apiKey = (credentials.apiKey || '').trim();
        if (!userId || !apiKey) {
            throw new BadRequestException('Falta el UserID o la API key de Falabella.');
        }

        await this.falabellaApi.verifyCredentials({ userId, apiKey });

        const connection = await this.findOrCreateConnection(scope, 'falabella', userId);
        connection.externalNickname = userId;
        connection.accessToken = apiKey;
        connection.refreshToken = null as any;
        connection.expiresAt = null; // las API keys no caducan
        connection.status = 'active';

        // Falabella usa la misma API para Perú, Chile y Colombia, así que el
        // país no se puede deducir de la credencial: se pregunta al conectar.
        // Si no viene, se conserva lo que ya hubiera antes de sobrescribir.
        connection.currency =
            monedaDePais(credentials.country) ?? connection.currency ?? monedaPorDefecto();

        const saved = await this.saveConnection(scope, connection, credentials.label);

        // Mejor esfuerzo: si falla, las ventas igual entran por la consulta periódica.
        if (this.publicApiUrl) {
            this.registerFalabellaWebhook(scope, saved.id).catch(error =>
                console.warn(`[Sync] No se pudo registrar el aviso de ventas de Falabella: ${error?.message}`),
            );
        }
        return { id: saved.id, marketplace: 'falabella', nickname: userId, currency: saved.currency ?? monedaPorDefecto() };
    }

    /**
     * Moneda guardada para una cuenta.
     * Devuelve `undefined` si no se guardó, para que quien llame decida.
     */
    private async monedaDeCuenta(connectionId: string): Promise<string | undefined> {
        const connection = await this.connectionRepository.findOne({
            where: { id: connectionId },
            select: { id: true, currency: true },
        });
        return connection?.currency ?? undefined;
    }

    credentialsOf(connection: MarketplaceConnection): FalabellaCredentials {
        return { userId: connection.externalUserId, apiKey: connection.accessToken };
    }

    /**
     * Producto de la tienda por su SKU. Si el SKU existe pero pertenece a otra
     * tienda del mismo dueño, se avisa en vez de pisarlo: dos tiendas no
     * comparten el stock de un producto.
     */
    async findProductBySku(
        scope: SyncScope,
        sku: string,
    ): Promise<{ product: Product | null; otraTienda: boolean }> {
        const found = await this.productRepository.findOne({
            where: [
                { sku, store: { id: scope.storeId } },
                { sku, owner: { id: scope.userId } },
            ],
            relations: { store: true },
        });
        if (!found) return { product: null, otraTienda: false };
        if (found.store && found.store.id !== scope.storeId) return { product: null, otraTienda: true };
        if (!found.store) {
            await this.productRepository.update(found.id, { store: { id: scope.storeId } } as any);
            found.store = { id: scope.storeId } as any;
        }
        return { product: found, otraTienda: false };
    }

    /** Credenciales descifradas de una cuenta de Falabella. Interna: ningún endpoint las expone. */
    async getFalabellaCredentials(connectionId: string): Promise<FalabellaCredentials> {
        const connection = await this.getValidConnectionById(connectionId);
        return { userId: connection.externalUserId, apiKey: connection.accessToken };
    }

    /**
     * Producto de la tienda por su id. Un producto sin tienda asignada (de
     * antes de este cambio) se acepta si es del usuario y se adopta: pasa a
     * la tienda desde la que se usa.
     */
    /**
     * Marca como importados de un canal los productos de la tienda que tienen una publicación en él y todavía no tienen origen:
     * sirve para lo que se importó antes de que se guardara de dónde venía. Sin `confirmar` solo cuenta, no escribe.
     */
    async marcarImportados(scope: SyncScope, canal: string, confirmar: boolean): Promise<{ canal: string; productos: number; marcados: number; skus: string[] }> {
        const enlaces = await this.listingLinkRepository.find({
            where: { marketplace: canal as any, product: { store: { id: scope.storeId }, importedFrom: IsNull() } },
            relations: { product: true },
        });
        const porId = new Map(enlaces.map((e) => [e.product.id, e.product.sku]));
        const ids = [...porId.keys()];
        if (confirmar && ids.length) await this.productRepository.update({ id: In(ids) }, { importedFrom: canal });
        return { canal, productos: ids.length, marcados: confirmar ? ids.length : 0, skus: [...porId.values()].slice(0, 10) };
    }

    async findScopedProduct(scope: SyncScope, productId: string): Promise<Product> {
        const product = await this.productRepository.findOne({
            where: [
                { id: productId, store: { id: scope.storeId } },
                { id: productId, store: IsNull(), owner: { id: scope.userId } },
            ],
            relations: { store: true },
        });
        if (!product) throw new NotFoundException('Producto no encontrado');
        if (!product.store) {
            try {
                await this.productRepository.update(product.id, { store: { id: scope.storeId } } as any);
            } catch (error: any) {
                // Ya hay otro producto con ese SKU en la tienda: el índice único de la base lo impide.
                if (error?.code === '23505') {
                    throw new ConflictException(`No se puede usar este producto en la tienda: ya existe otro con el SKU "${product.sku}" en ella.`);
                }
                throw error;
            }
            product.store = { id: scope.storeId } as any;
        }
        return product;
    }

    // ─────────────────────────────────────────────────────────────
    // Falabella: traer las publicaciones que ya existen
    // ─────────────────────────────────────────────────────────────

    /**
     * Cómo se traduce el estado de una ficha de Falabella al nuestro.
     *
     * El control de calidad manda sobre el estado: una ficha «activa» pero
     * rechazada por QC no se ve en la tienda, y mostrarla como publicada sería
     * justo el tipo de mentira que este módulo viene a quitar.
     */
    private estadoDeFicha(producto: FalabellaProduct): ListingLink['syncStatus'] {
        // El control de calidad manda: una ficha rechazada no la ve nadie,
        // por mucho que su unidad de negocio diga que está activa.
        const qc = String(producto.QCStatus ?? '').trim().toLowerCase();
        if (qc === 'rejected') return 'error';

        const unidad = unidadPrincipal(producto);
        const estado = String(unidad.Status ?? '').trim().toLowerCase();

        if (estado === 'inactive' || estado === 'deleted') return 'paused';

        // Activa pero sin publicar es el limbo de siempre: aprobada y todavía
        // no visible en la tienda. Mostrarla como publicada sería mentir.
        if (estado === 'active') {
            return String(unidad.IsPublished ?? '') === '1' ? 'published' : 'pending';
        }

        return 'pending';
    }

    /**
     * Nota de calidad de la ficha, de 0 a 100, según Falabella.
     * Es la medida de optimización que hasta ahora se llevaba a mano.
     */
    private notaDeFicha(producto: FalabellaProduct): number | null {
        const nota = Number(producto.ContentScore);
        if (!Number.isFinite(nota)) return null;
        return Math.max(0, Math.min(100, Math.round(nota)));
    }

    /**
     * Trae de un tirón todas las publicaciones que el vendedor ya tiene en
     * Falabella y las enlaza con el catálogo de Synkro.
     *
     * Es la alternativa a que el cliente rellene una hoja a mano: si tiene la
     * cuenta conectada, en un clic sabemos qué está publicado de verdad y en
     * qué estado, sin depender de nadie.
     *
     * Con `dryRun` no escribe nada: solo cuenta qué pasaría. Se usa para
     * enseñar la previsualización antes de tocar el catálogo, porque un
     * vendedor con cientos de fichas no espera que le aparezcan cientos de
     * productos nuevos sin avisar.
     */
    /** Lo registra el módulo de IA: propone los ejes de una familia cuando la página pública no los dio. */
    proponerEjesConIA?: ProponerEjesConIA;
    /** Lo registra el módulo de IA: sugiere el color de cada oferta de una familia de Ripley mirando sus fotos. */
    coloresConIA?: (familias: import('../ai/product-vision.service').FamiliaParaColores[]) => Promise<import('../ai/product-vision.service').ColoresDeFamilia[]>;
    /** Lo registra el módulo de IA: elige la categoría de WooCommerce entre las de la tienda (nombre + descripción + foto). */
    categoriaWooConIA?: (entrada: { producto: string; descripcion?: string | null; imagen?: string | null; categorias: { id: number; ruta: string }[] }) => Promise<{ id: number | null; motivo: string }>;

    async importFalabellaListings(
        scope: SyncScope,
        connectionId: string | undefined,
        options: { dryRun?: boolean; gruposManuales?: EntradaManual[] } = {},
    ) {
        const userId = scope.userId;
        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        const credentials = this.credentialsOf(connection);
        const { productos, incompleto } = await this.falabellaApi.getAllProducts(credentials);

        let sumaNotas = 0;
        let conNota = 0;
        const vinculados = new Map<string, Product>();

        const resumen = {
            total: productos.length,
            yaEnCatalogo: 0,
            nuevas: 0,
            enlazadas: 0,
            /** Fichas cuyo SKU ya existe en otra tienda tuya: no se tocan. */
            enOtraTienda: 0,
            incompleto,
            /** Fichas que son variantes de un mismo producto (mismo ParentSku): cómo quedarían agrupadas. */
            variantes: {
                grupos: 0,
                variantes: 0,
                ejemplos: [] as { parentSku: string; nombre: string; ejes: { name: string; values: string[] }[]; variantes: number }[],
                sinResolver: [] as GrupoSinResolver[],
                aplicado: null as ResultadoDeAgrupar | null,
                /** Familias que ya estaban agrupadas en Synkro (a mano o antes): no se vuelven a proponer. */
                yaAgrupadas: 0,
                /** Familias que la persona estructuró a mano en la vista previa y se agruparon en esta misma importación. */
                manuales: null as ResultadoDeAgrupar | null,
                /** Lectura de la página pública de Falabella para las familias que los atributos no resolvieron. */
                paginaPublica: { familias: 0, leidas: 0, resueltas: 0, bloqueada: false, pendientes: 0, sinDatos: [] as { parentSku: string; motivo: string }[] },
                /** Segundo recurso: la IA propone los ejes y se comprueban contra los datos de cada ficha. */
                ia: { intentadas: 0, resueltas: 0, pendientes: 0 },
            },
            porEstado: {} as Record<string, number>,
            /** Media de la nota de calidad que pone Falabella. */
            notaMedia: null as number | null,
            /** Cuántas fichas traen descripción, marca y atributos (lo que se guarda como referencia y rellena lo vacío del producto). */
            contenido: { conDescripcion: 0, conMarca: 0, conAtributos: 0, productosCompletados: 0 },
            ejemplos: [] as {
                sku: string; nombre: string; estado: string;
                nota: number | null; enCatalogo: boolean;
            }[],
        };

        for (const producto of productos) {
            const sku = String(producto.SellerSku ?? '').trim();
            if (!sku) continue;

            const estado = this.estadoDeFicha(producto);
            const nota = this.notaDeFicha(producto);
            resumen.porEstado[estado] = (resumen.porEstado[estado] ?? 0) + 1;
            if (nota !== null) { sumaNotas += nota; conNota++; }
            const traido = contenidoDeFichaFalabella(producto);
            const lo = resumenDeContenido(traido);
            if (lo.descripcion) resumen.contenido.conDescripcion++;
            if (lo.marca) resumen.contenido.conMarca++;
            if (lo.atributos) resumen.contenido.conAtributos++;

            const encontrado = await this.findProductBySku(scope, sku);
            if (encontrado.otraTienda) {
                resumen.enOtraTienda++;
                continue;
            }
            let product = encontrado.product;
            const estabaEnCatalogo = !!product;

            if (estabaEnCatalogo) resumen.yaEnCatalogo++;
            else resumen.nuevas++;

            if (resumen.ejemplos.length < 10) {
                resumen.ejemplos.push({
                    sku,
                    nombre: String(producto.Name ?? '').slice(0, 80),
                    estado,
                    nota,
                    enCatalogo: estabaEnCatalogo,
                });
            }

            if (options.dryRun) continue;

            // Precio y stock viven dentro de la unidad de negocio, no en la
            // raíz. Falabella los manda como texto; un catálogo sin precio es
            // válido, así que "sin precio" se guarda vacío y no como cero,
            // que se leería como producto regalado.
            //
            // El precio de Synkro es el REGULAR: es el que se manda de vuelta a
            // Falabella al editar, y ahí el descuento (SpecialPrice) es otro
            // campo. Si Synkro guardara el precio rebajado como suyo, el
            // siguiente envío dejaría el regular igual o por debajo de la
            // promoción.
            const unidad = unidadPrincipal(producto);
            const { regular: precio, descuento } = preciosDeUnidad(unidad);
            const existencias = Number(unidad.Stock ?? 0) || 0;
            const imagenes = imagenesDeFicha(producto);
            const categoria = categoriaDeFicha(producto);

            // El producto que aún no tenemos se crea con lo poco que Falabella
            // devuelve, y queda como borrador: es un registro de que la ficha
            // existe, no un producto listo para publicar en otros canales.
            if (!product) {
                const nuevo = this.productRepository.create({
                    sku,
                    name: String(producto.Name ?? sku).slice(0, 250),
                    description: '',
                    price: precio ?? undefined,
                    stock: existencias,
                    status: 'draft',
                    importedFrom: 'falabella',
                    // La categoría de la ficha viene con ella: no hay que volver a elegirla.
                    ...(categoria ? { marketplaceIds: { falabella_category_id: categoria } } : {}),
                    owner: { id: userId } as any,
                    store: { id: scope.storeId } as any,
                    // Cada variante es su propio SKU en Falabella, con su imagen.
                    images: imagenes.map(url => ({ url })) as any,
                });
                product = await this.productRepository.save(nuevo);
            } else if (categoria && !this.categoriaFalabella(product)) {
                // Un producto que ya estaba sin categoría la recibe de la ficha; una que ya tenía no se cambia.
                product.marketplaceIds = { ...((product.marketplaceIds as any) || {}), falabella_category_id: categoria };
                product = await this.productRepository.save(product);
            }

            // Lo que Falabella ya tiene de la ficha (descripción, marca, atributos) se guarda como referencia y rellena solo lo vacío.
            if (aplicarContenidoImportado(product, 'falabella', traido)) {
                product = await this.productRepository.save(product);
                resumen.contenido.productosCompletados++;
            }

            const externalId = String(producto.ShopSku ?? sku);

            let enlace = await this.listingLinkRepository.findOne({
                where: { product: { id: product.id }, connection: { id: connection.id } },
            });
            if (enlace?.syncStatus === 'removed') continue; // la quitaron a propósito desde Synkro: no se vuelve a enlazar sola
            if (!enlace) {
                enlace = this.listingLinkRepository.create({
                    marketplace: 'falabella',
                    product: { id: product.id } as any,
                    connection: { id: connection.id } as any,
                });
            }

            // Un producto que ya existía y nunca se tocó desde la última
            // sincronización guardaba el precio rebajado (así importaba antes):
            // se corrige al regular. Si el usuario lo editó, no se pisa.
            if (
                estabaEnCatalogo && precio !== null && descuento !== null &&
                enlace.lastPriceSynced != null &&
                Number(product.price) === Number(enlace.lastPriceSynced) &&
                Number(product.price) !== precio
            ) {
                product.price = precio as any;
                await this.productRepository.save(product);
            }

            // El descuento vigente en Falabella (con sus fechas) pasa al producto si este no tiene uno propio: sin eso, el
            // siguiente envío de contenido salía sin descuento y Falabella lo quitaba. Nunca se pisa un descuento ya fijado.
            if (descuento !== null && (product.salePrice === null || product.salePrice === undefined)) {
                const desde = fechaDeFalabella(unidad.SpecialFromDate);
                const hasta = fechaDeFalabella(unidad.SpecialToDate);
                product.salePrice = descuento as any;
                product.saleStartDate = desde;
                product.saleEndDate = hasta;
                product = await this.productRepository.save(product);
                // Ya está en Falabella: no hace falta enviárselo de vuelta.
                enlace.lastPromoSynced = `${Math.round(descuento * 100) / 100}|${desde ?? ''}|${hasta ?? ''}`;
            }

            enlace.externalId = externalId;
            enlace.permalink = producto.Url ?? enlace.permalink ?? null as any;
            enlace.syncStatus = estado;
            enlace.lastStockSynced = existencias;
            enlace.lastPriceSynced = precio as any;
            enlace.regularPrice = precio;
            enlace.salePrice = descuento;
            enlace.imageUrl = imagenes[0] ?? null;
            enlace.variation = producto.Variation ? String(producto.Variation).slice(0, 200) : null;
            enlace.parentSku = producto.ParentSku ? String(producto.ParentSku).slice(0, 200) : null;
            enlace.qualityScore = nota;
            enlace.lastSyncedAt = new Date();
            enlace.lastError = estado === 'error'
                ? 'Falabella rechazó la ficha en su control de calidad.'
                : null as any;

            await this.listingLinkRepository.save(enlace);
            vinculados.set(sku, product);
            resumen.enlazadas++;
        }

        // Las fichas que son variantes de un mismo producto (mismo ParentSku) se agrupan con sus ejes; la vista previa
        // (dryRun) solo cuenta cómo quedarían.
        const plan = planearGruposDeFalabella(productos);
        // Lo que la persona estructuró a mano manda sobre lo que Synkro pudo armar solo con esa misma familia.
        const manuales = options.gruposManuales ?? [];
        if (manuales.length) {
            const claves = new Set(manuales.map((m) => String(m.parentSku ?? '').trim().toLowerCase()));
            plan.grupos = plan.grupos.filter((g) => !claves.has(g.parentSku.trim().toLowerCase()));
        }
        // Lo que dijo la página de cada ficha (aunque no bastara para armar el grupo) también le sirve a la IA como evidencia.
        resumen.variantes.yaAgrupadas = await this.quitarYaAgrupadas(scope, plan);
        const datosDePagina = new Map<string, Record<string, string>>();
        await this.completarConPaginaPublica(productos, plan, resumen.variantes.paginaPublica, datosDePagina);
        await this.completarConIA(productos, plan, resumen.variantes.ia, datosDePagina);
        resumen.variantes.grupos = plan.grupos.length;
        resumen.variantes.variantes = plan.grupos.reduce((n, g) => n + g.variants.length, 0);
        resumen.variantes.sinResolver = plan.sinResolver;
        resumen.variantes.ejemplos = plan.grupos.slice(0, 8).map(g => ({ parentSku: g.parentSku, nombre: g.name, ejes: g.axes, variantes: g.variants.length }));
        if (!options.dryRun && this.variantImport && plan.grupos.length) {
            resumen.variantes.aplicado = await this.variantImport.aplicar(scope, plan.grupos, vinculados);
        }
        // Las familias estructuradas a mano se agrupan ahora que sus productos ya existen: todo en un solo paso.
        if (!options.dryRun && this.variantImport && manuales.length) {
            resumen.variantes.manuales = await this.variantImport.aplicarManuales(scope, manuales, vinculados);
        }

        resumen.notaMedia = conNota > 0 ? Math.round(sumaNotas / conNota) : null;

        if (!options.dryRun && resumen.enlazadas > 0) {
            await this.notifications.notify(userId, {
                type: 'import',
                severity: incompleto ? 'warning' : 'success',
                title: `Falabella: ${resumen.enlazadas} publicaciones importadas`,
                body:
                    `${resumen.yaEnCatalogo} ya estaban en tu catálogo y ${resumen.nuevas} se ` +
                    `crearon como borrador.` +
                    (incompleto ? ' El catálogo es muy grande y quedaron fichas sin leer.' : ''),
                marketplace: 'falabella',
                meta: { total: resumen.total, porEstado: resumen.porEstado },
                storeId: scope.storeId,
            });
        }

        return resumen;
    }

    private static readonly MAX_FAMILIAS_IA_POR_IMPORTACION = 30;

    /**
     * Segundo recurso, antes de pedirle al usuario que estructure a mano: una IA propone el eje y el valor de cada SKU y la
     * propuesta se comprueba contra los datos de cada ficha. Lo que no se pueda comprobar no se aplica: queda para la
     * revisión manual con la propuesta como sugerencia.
     */
    private async completarConIA(
        productos: FalabellaProduct[],
        plan: ReturnType<typeof planearGruposDeFalabella>,
        informe: { intentadas: number; resueltas: number; pendientes: number },
        datosDePagina: Map<string, Record<string, string>> = new Map(),
    ) {
        if (!this.proponerEjesConIA || !plan.sinResolver.length) return;
        const porSku = new Map(productos.map(p => [String(p.SellerSku).trim(), p]));
        const pendientes = [...plan.sinResolver];
        const tomar = async (grupo: (typeof pendientes)[number]) => {
            const fichasOriginales = grupo.skus.map(s => porSku.get(s)).filter((f): f is FalabellaProduct => !!f);
            if (fichasOriginales.length < 2) return;
            const fichas: FichaParaIA[] = fichasOriginales.map(f => ({
                sellerSku: sku0(f),
                nombre: String(f.Name ?? ''),
                variation: f.Variation ? String(f.Variation) : null,
                atributos: {
                    ...Object.fromEntries(Object.entries(f.ProductData ?? {}).filter(([, v]) => (typeof v === 'string' || typeof v === 'number') && String(v).length <= 40).slice(0, 30).map(([k, v]) => [k, String(v)])),
                    // Lo que mostró la página pública de esta ficha (talla, color…), si se pudo leer.
                    ...Object.fromEntries(Object.entries(datosDePagina.get(sku0(f)) ?? {}).map(([k, v]) => [`pagina_${k}`, v])),
                },
            }));
            informe.intentadas++;
            const propuesta = await this.propuestaDeIA(fichas, grupo.parentSku);

            const r = validarPropuestaDeIA(fichas, propuesta);
            if (r.plan) {
                plan.grupos.push({ ...r.plan, parentSku: grupo.parentSku, name: nombreDelGrupo(fichasOriginales, r.plan.axes, r.plan.variants[0].values, grupo.parentSku) });
                plan.sinResolver = plan.sinResolver.filter(g => g !== grupo);
                informe.resueltas++;
            } else {
                grupo.motivo = `${grupo.motivo}. IA: ${r.motivo}`;
                if (propuesta) {
                    // Solo se sugiere lo que tiene respaldo en la ficha: un código del SKU («BGT») no sirve de punto de partida.
                    const valores: Record<string, Record<string, string>> = {};
                    for (const f of fichas) {
                        for (const [eje, v] of Object.entries(propuesta.valores?.[f.sellerSku] ?? {})) {
                            if (typeof v === 'string' && respaldado(v, f)) (valores[f.sellerSku] ??= {})[eje] = v;
                        }
                    }
                    grupo.sugerencia = { ejes: propuesta.ejes.map(e => e.nombre), valores, motivo: r.motivo ?? '' };
                }
            }
        };
        // Varias familias a la vez (la IA tarda unos segundos por familia), sin pasarse de unas pocas en paralelo.
        const lote = pendientes.slice(0, SyncService.MAX_FAMILIAS_IA_POR_IMPORTACION);
        for (let i = 0; i < lote.length; i += 4) await Promise.all(lote.slice(i, i + 4).map(tomar));
        informe.pendientes = plan.sinResolver.length;
    }

    /** La propuesta de la IA para una familia, recordada una semana: la vista previa no repite las mismas consultas. */
    private async propuestaDeIA(fichas: FichaParaIA[], parentSku: string): Promise<PropuestaDeEjes | null> {
        const clave = 'ia-ejes:' + createHash('sha1').update(JSON.stringify(fichas)).digest('hex');
        try {
            const guardada = await this.redis.get(clave);
            if (guardada) return JSON.parse(guardada) as PropuestaDeEjes;
        } catch { /* sin caché se consulta de nuevo */ }
        try {
            const propuesta = await this.proponerEjesConIA!(fichas);
            if (propuesta) { try { await this.redis.set(clave, JSON.stringify(propuesta), 'EX', 7 * 86_400); } catch { /* sin caché */ } }
            return propuesta;
        } catch (error: any) {
            console.warn(`[Sync] La IA no pudo proponer los ejes de ${parentSku}: ${error?.message}`);
            return null;
        }
    }

    /** Los atributos que Mercado Libre admite como variación en una categoría (con sus valores, si los restringe). Solo consulta. */
    async ejesDeVariacionMeli(categoryId: string): Promise<{ id: string; label: string; options?: string[] }[]> {
        const atributos = await this.meliApi.getCategoryAttributes(categoryId);
        return (atributos ?? [])
            .filter((a: any) => a?.tags?.variation_attribute || a?.tags?.allow_variations)
            .map((a: any) => {
                const options = (Array.isArray(a?.values) ? a.values : []).map((v: any) => String(v?.name ?? '')).filter(Boolean);
                return { id: String(a.id), label: String(a.name ?? a.id), ...(options.length ? { options } : {}) };
            });
    }

    /** Los atributos de lista cerrada de una categoría de Mercado Libre, con sus opciones (color principal, material…). Solo consulta. */
    async listasCerradasMeli(categoryId: string): Promise<{ id: string; label: string; options: string[] }[]> {
        const atributos = await this.meliApi.getCategoryAttributes(categoryId);
        return (atributos ?? [])
            .filter((a: any) => a?.value_type === 'list')
            .map((a: any) => ({
                id: String(a.id),
                label: String(a.name ?? a.id),
                options: (Array.isArray(a?.values) ? a.values : []).map((v: any) => String(v?.name ?? '')).filter(Boolean),
            }))
            .filter((a) => a.options.length);
    }

    /** De cada categoría de las publicaciones, qué atributos admite Mercado Libre como variación (una consulta por categoría). */
    private async atributosDeVariacionMeli(items: any[]): Promise<Map<string, Set<string>>> {
        const salida = new Map<string, Set<string>>();
        const categorias = [...new Set(items.filter(i => i?.family_id && i?.category_id).map(i => String(i.category_id)))].slice(0, 30);
        for (const categoria of categorias) {
            try {
                const atributos = await this.meliApi.getCategoryAttributes(categoria);
                const ids = (atributos ?? []).filter((a: any) => a?.tags?.variation_attribute || a?.tags?.allow_variations).map((a: any) => String(a.id));
                if (ids.length) salida.set(categoria, new Set(ids));
            } catch { /* sin esa lista se usan los atributos habituales */ }
        }
        return salida;
    }

    /**
     * Quita del plan lo que ya está agrupado en Synkro (a mano o en una importación anterior): ni vuelve a salir como
     * «Estructurar» ni se gasta la IA en ello, y la estructura que la persona definió se respeta. Devuelve cuántas quitó.
     */
    private async quitarYaAgrupadas(scope: SyncScope, plan: { grupos: PlanDeGrupo[]; sinResolver: GrupoSinResolver[] }): Promise<number> {
        const skus = [...new Set([...plan.grupos.flatMap(g => g.variants.map(v => v.sellerSku)), ...plan.sinResolver.flatMap(g => g.skus)])];
        if (!skus.length || typeof (this.productRepository as any).createQueryBuilder !== 'function') return 0;
        const agrupados = new Set<string>();
        try {
            for (let i = 0; i < skus.length; i += 500) {
                const filas: { sku: string }[] = await this.productRepository.createQueryBuilder('p')
                    .select('p.sku', 'sku')
                    .where('(p.storeId = :storeId OR (p.storeId IS NULL AND p.ownerId = :userId))', { storeId: scope.storeId, userId: scope.userId })
                    .andWhere('p."groupId" IS NOT NULL')
                    .andWhere('LOWER(TRIM(p.sku)) IN (:...skus)', { skus: skus.slice(i, i + 500).map(x => x.trim().toLowerCase()) })
                    .getRawMany();
                for (const f of filas) agrupados.add(String(f.sku).trim().toLowerCase());
            }
        } catch { return 0; }
        const ya = (sku: string) => agrupados.has(sku.trim().toLowerCase());
        const antes = plan.grupos.length + plan.sinResolver.length;
        plan.grupos = plan.grupos.filter(g => !g.variants.every(v => ya(v.sellerSku)));
        plan.sinResolver = plan.sinResolver.filter(g => !(g.skus.length > 0 && g.skus.every(ya)));
        return antes - (plan.grupos.length + plan.sinResolver.length);
    }

    /** Cuántas páginas públicas se leen en una importación: pocas peticiones; el resto queda para la siguiente. */
    private static readonly MAX_PAGINAS_POR_IMPORTACION = 40;

    /**
     * Las familias que Falabella junta en una misma página pública y que los atributos no pudieron resolver se completan
     * con lo que dice esa página (color y talla reales de cada variante). Si Falabella bloquea la lectura se detiene y esas
     * familias quedan sin agrupar; nunca se adivina.
     */
    private async completarConPaginaPublica(
        productos: FalabellaProduct[],
        plan: ReturnType<typeof planearGruposDeFalabella>,
        informe: { familias: number; leidas: number; resueltas: number; bloqueada: boolean; pendientes: number; sinDatos: { parentSku: string; motivo: string }[] },
        datosDePagina: Map<string, Record<string, string>> = new Map(),
    ) {
        if (!this.publicPage) return;
        const sku = sku0;
        const resueltos = new Set(plan.grupos.flatMap(g => g.variants.map(v => v.sellerSku)));
        const porResolver = familiasPorPagina(productos).filter(f => !f.fichas.every(x => resueltos.has(sku(x))));
        informe.familias = porResolver.length;

        for (const familia of porResolver.slice(0, SyncService.MAX_PAGINAS_POR_IMPORTACION)) {
            const lectura = await this.publicPage.leer(familia.url);
            if (lectura.bloqueada) { informe.bloqueada = true; break; }
            informe.leidas++;
            if (lectura.ok) {
                const porSkuDePagina = new Map<string, VarianteDePagina>();
                for (const v of lectura.variantes) for (const s of v.sellerSkus) porSkuDePagina.set(skuComparable(s), v);
                for (const f of familia.fichas) {
                    const v = porSkuDePagina.get(skuComparable(sku(f)));
                    if (v && Object.keys(v.atributos).length) datosDePagina.set(sku(f), v.atributos);
                }
            }

            const frecuencia = new Map<string, number>();
            for (const f of familia.fichas) { const p = String(f.ParentSku ?? '').trim(); if (p) frecuencia.set(p, (frecuencia.get(p) ?? 0) + 1); }
            const parentSku = [...frecuencia.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? `FAL-${familia.productId}`;

            const r = planearGrupoDesdePagina(familia, lectura, '', parentSku);
            if (!r.plan) { informe.sinDatos.push({ parentSku, motivo: r.motivo ?? 'sin datos' }); continue; }

            r.plan.name = nombreDelGrupo(familia.fichas, r.plan.axes, r.plan.variants[0].values, parentSku);
            // La página manda sobre lo que se dedujo de los atributos para esas mismas fichas.
            const skusDeLaPagina = new Set(r.plan.variants.map(v => v.sellerSku));
            plan.grupos = plan.grupos.filter(g => !g.variants.some(v => skusDeLaPagina.has(v.sellerSku)));
            plan.sinResolver = plan.sinResolver.filter(g => !g.skus.every(s => skusDeLaPagina.has(s)));
            plan.grupos.push(r.plan);
            informe.resueltas++;
        }
        informe.pendientes = Math.max(0, porResolver.length - informe.leidas);
    }

    // ─────────────────────────────────────────────────────────────
    // Publishing
    // ─────────────────────────────────────────────────────────────

    /** Enqueues one publish job per marketplace and returns immediately. */
    async enqueuePublish(
        scope: SyncScope,
        productId: string,
        marketplaces: string[],
        connectionIds: Record<string, string> = {},
    ) {
        const product = await this.findScopedProduct(scope, productId);
        if (product.price === null || product.price === undefined) {
            throw new BadRequestException('El producto necesita un precio antes de publicarse.');
        }

        const encoladas: string[] = [];
        const enviando: string[] = [];
        for (const marketplace of marketplaces) {
            // Validate the connection now so the user gets an immediate error
            const connection = await this.resolveConnection(scope.storeId, marketplace, connectionIds[marketplace]);
            const enlaceActual = await this.listingLinkRepository.findOne({
                where: { product: { id: productId }, connection: { id: connection.id } },
                select: { id: true, syncStatus: true, updatedAt: true },
            });
            if (enlaceActual?.syncStatus === 'published') continue; // ya está en vivo: lo que cambia después va por el inventario
            // Un segundo clic mientras el canal todavía procesa el primero: no se manda otro envío (gastaría llamadas
            // de Falabella y Falabella lo rechazaría por SKU repetido). Si lleva mucho «pendiente» se deja reintentar.
            if (enlaceActual?.syncStatus === 'pending' && Date.now() - new Date(enlaceActual.updatedAt).getTime() < 15 * 60_000) {
                enviando.push(marketplace);
                continue;
            }
            encoladas.push(marketplace);
            let opciones: Record<string, any> | undefined;
            if (marketplace === 'falabella') {
                // Falabella limita las llamadas de envío (50 seguidas y luego 2 minutos): si se pasa, se reintenta más tarde.
                opciones = { attempts: 5, backoff: { type: 'exponential', delay: 120_000 } };
            } else if (marketplace === 'ripley') {
                // Ripley recibe el producto (o el grupo entero) en UN envío de catálogo: sin reintentos automáticos (un reintento
                // podría duplicar fichas) y con un mismo id por cuenta y grupo para que no salgan dos a la vez.
                const conGrupoR = await this.productRepository.findOne({ where: { id: productId }, relations: { group: true } });
                opciones = {
                    attempts: 1,
                    jobId: `ripley-publish-${connection.id}-${conGrupoR?.group?.id ?? productId}`,
                    removeOnComplete: true,
                    removeOnFail: true,
                };
            } else if (marketplace === 'woocommerce') {
                // WooCommerce publica el grupo entero en un solo trabajo: con un mismo id, las variantes de un grupo no lo repiten
                // (dos trabajos a la vez crearían el producto dos veces). El id se libera al terminar para poder volver a publicar.
                const conGrupo = await this.productRepository.findOne({ where: { id: productId }, relations: { group: true } });
                opciones = {
                    attempts: 3,
                    backoff: { type: 'exponential', delay: 60_000 },
                    jobId: `woo-publish-${connection.id}-${conGrupo?.group?.id ?? productId}`,
                    removeOnComplete: true,
                    removeOnFail: true,
                };
            }
            await this.syncQueue.add('publish', {
                productId,
                userId: scope.userId,
                storeId: scope.storeId,
                marketplace,
                connectionId: connection.id,
                ...(marketplace === 'ripley' ? { alGrupo: false } : {}),
            }, opciones);
        }

        if (!encoladas.length) {
            if (enviando.length) throw new BadRequestException(`Este producto ya se está publicando en ${enviando.map(nombreCanal).join(', ')}: espera a que termine.`);
            throw new BadRequestException(`Este producto ya está publicado en ${marketplaces.map(nombreCanal).join(', ')}.`);
        }
        return {
            message: `Publicación encolada en: ${encoladas.join(', ')}. Recibirás el estado en /sync/products/${productId}/status.`,
        };
    }

    /**
     * Como enqueuePublish, pero un producto con variantes se publica entero: cada variante del grupo recibe su orden.
     * Las que ya estaban publicadas o en proceso se saltan; solo falla si NINGUNA pudo encolarse.
     */
    async enqueuePublishFamilia(scope: SyncScope, productId: string, marketplaces: string[], connectionIds: Record<string, string> = {}) {
        const familia = await this.familiaDe(scope, productId);
        if (familia.length === 1) return this.enqueuePublish(scope, productId, marketplaces, connectionIds);

        let encoladas = 0;
        let ultimoError: unknown = null;
        // Falabella: todas las variantes en UN solo envío. De a una, 32 altas (más sus fotos) pasan el límite de llamadas de Falabella y
        // varias altas a la vez de la misma familia pueden terminar en familias separadas.
        const aparte = marketplaces.includes('falabella');
        // Ripley: el grupo entero va en UN envío (cada variante es una fila del mismo archivo), no un envío por variante.
        if (marketplaces.includes('ripley')) {
            try {
                const conexion = await this.resolveConnection(scope.storeId, 'ripley', connectionIds['ripley']);
                const grupoId = (familia[0] as any).group?.id ?? familia[0].id;
                await this.syncQueue.add('publish', {
                    productId: familia[0].id, userId: scope.userId, storeId: scope.storeId, marketplace: 'ripley', connectionId: conexion.id, alGrupo: true,
                }, { attempts: 1, jobId: `ripley-publish-${conexion.id}-${grupoId}`, removeOnComplete: true, removeOnFail: true });
                encoladas = Math.max(encoladas, familia.length);
            } catch (error) {
                ultimoError = error;
            }
        }
        const resto = marketplaces.filter((m) => m !== 'falabella' && m !== 'ripley');
        if (aparte) {
            try {
                const n = await this.encolarFamiliaEnFalabella(scope, familia, connectionIds['falabella']);
                encoladas = Math.max(encoladas, n);
            } catch (error) {
                ultimoError = error;
            }
        }
        for (const miembro of familia) {
            if (!resto.length) break;
            try {
                await this.enqueuePublish(scope, miembro.id, resto, connectionIds);
                encoladas++;
            } catch (error) {
                ultimoError = error;
            }
        }
        if (!encoladas) throw ultimoError;
        return { message: `Publicación encolada para ${encoladas} de ${familia.length} variantes en: ${marketplaces.join(', ')}.` };
    }

    /**
     * Encola UN trabajo que publica en Falabella todas las variantes de una familia que aún no están publicadas ni en proceso.
     * Devuelve cuántas variantes entraron. Si queda una sola, sale como siempre.
     */
    private async encolarFamiliaEnFalabella(scope: SyncScope, familia: Product[], connectionId?: string): Promise<number> {
        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        const pendientes: Product[] = [];
        for (const miembro of familia) {
            if (miembro.price === null || miembro.price === undefined) continue;
            const enlace = await this.listingLinkRepository.findOne({
                where: { product: { id: miembro.id }, connection: { id: connection.id } },
                select: { id: true, syncStatus: true, updatedAt: true },
            });
            if (enlace?.syncStatus === 'published') continue;
            if (enlace?.syncStatus === 'pending' && Date.now() - new Date(enlace.updatedAt).getTime() < 15 * 60_000) continue;
            pendientes.push(miembro);
        }
        if (!pendientes.length) throw new BadRequestException('Las variantes ya están publicadas o en proceso en Falabella.');
        if (pendientes.length === 1) {
            await this.enqueuePublish(scope, pendientes[0].id, ['falabella'], { falabella: connection.id });
            return 1;
        }
        await this.syncQueue.add('publish', {
            productId: pendientes[0].id,
            productIds: pendientes.map((p) => p.id),
            userId: scope.userId,
            storeId: scope.storeId,
            marketplace: 'falabella',
            connectionId: connection.id,
        }, { attempts: 5, backoff: { type: 'exponential', delay: 120_000 } });
        return pendientes.length;
    }

    /**
     * Publica en Falabella, en un solo envío, varias variantes de una familia. Las que Falabella rechaza por lo que le falta
     * (medidas, datos de categoría…) quedan marcadas con su motivo; las demás siguen. Lo que ya existía en Falabella no es un fallo.
     */
    async publicarFamiliaEnFalabella(scope: SyncScope, connectionId: string, productIds: string[]) {
        const resultado = await this.publishBatchToFalabella(scope, connectionId, productIds);
        const productos = await this.productRepository.find({ where: { id: In(productIds) }, select: { id: true, sku: true } as any });
        const idDe = new Map(productos.map((p) => [p.sku, p.id]));
        for (const r of resultado.rechazados) {
            if (/^ya (est[aá] publicado|exist[ií]a)/.test(r.motivo)) continue;
            const id = idDe.get(r.sku);
            if (id) await this.marcarPublicacionFallida(id, connectionId, scope.userId, r.motivo);
        }
        return resultado;
    }

    /**
     * Un envío a Ripley deja a cada producto con una publicación «en proceso» en esa cuenta: así aparece en la lista de productos y en
     * sus canales mientras Ripley lo aprueba. La revisión periódica la pasa a «publicada» cuando la oferta existe, o a «error» si Ripley
     * rechazó el envío. Lo que ya está publicado o pausado no se toca.
     */
    async registrarEnvioARipley(productIds: string[], connectionId: string): Promise<void> {
        for (const id of [...new Set(productIds)]) {
            const previo = await this.listingLinkRepository.findOne({ where: { product: { id }, connection: { id: connectionId } } });
            if (previo && (previo.syncStatus === 'published' || previo.syncStatus === 'paused')) continue;
            const enlace = previo ?? this.listingLinkRepository.create({ marketplace: 'ripley', externalId: '', product: { id } as any, connection: { id: connectionId } as any });
            enlace.syncStatus = 'pending';
            enlace.lastError = null as any;
            await this.listingLinkRepository.save(enlace);
        }
    }

    /** Avisa a la persona cómo salió el envío de un producto a Ripley (lo hace la cola, no hay nadie mirando la pantalla). */
    async avisarEnvioARipley(userId: string, productId: string, resultado: { ok: boolean; parcial?: boolean; texto: string; sku?: string }): Promise<void> {
        await this.notifications.notify(userId, {
            type: resultado.ok ? 'publish' : 'publish-error',
            severity: resultado.ok ? 'success' : resultado.parcial ? 'warning' : 'error',
            title: resultado.ok ? 'Enviado a Ripley' : resultado.parcial ? 'Enviado a Ripley, con productos que no salieron' : 'No se pudo enviar a Ripley',
            body: resultado.texto.slice(0, 500),
            marketplace: 'ripley',
            meta: { productId, sku: resultado.sku },
        }).catch(() => undefined);
    }

    /** El producto y, si es una variante, todas las de su grupo: en un canal se lanzan juntas. Sin grupo, solo él. */
    /** Un producto de la tienda con ese SKU que no sea de los indicados (sin importar mayúsculas ni espacios); null si no hay. */
    async productoAjenoConSku(scope: SyncScope, sku: string, excluirIds: string[]): Promise<{ id: string; name: string } | null> {
        const qb = this.productRepository.createQueryBuilder('p')
            .where('p."storeId" = :storeId', { storeId: scope.storeId })
            .andWhere('LOWER(TRIM(p.sku)) = :sku', { sku: String(sku ?? '').trim().toLowerCase() });
        if (excluirIds.length) qb.andWhere('p.id NOT IN (:...excluirIds)', { excluirIds });
        const p = await qb.getOne();
        return p ? { id: p.id, name: p.name } : null;
    }

    async familiaDe(scope: SyncScope, productId: string): Promise<Product[]> {
        const producto = await this.findScopedProduct(scope, productId);
        const conGrupo = await this.productRepository.findOne({ where: { id: producto.id }, relations: { group: true } });
        if (!conGrupo?.group) return [producto];
        const miembros = await this.productRepository.find({ where: { group: { id: conGrupo.group.id } }, order: { createdAt: 'ASC' } });
        for (const m of miembros) m.group = conGrupo.group;
        return miembros.length ? miembros : [producto];
    }

    /** Executed by the queue processor: actually publishes on Mercado Libre. */
    async publishToMeli(productId: string, userId: string, connectionId: string): Promise<ListingLink> {
        const product = await this.productRepository.findOne({ where: { id: productId }, relations: { group: true } });
        if (!product) {
            throw new NotFoundException('Producto no encontrado');
        }

        let link = await this.listingLinkRepository.findOne({
            where: { product: { id: productId }, connection: { id: connectionId } },
        });
        if (link?.syncStatus === 'published') {
            return link; // already live — inventory updates go through syncInventory
        }
        if (!link) {
            link = this.listingLinkRepository.create({
                marketplace: 'mercadolibre',
                externalId: '',
                product,
                connection: { id: connectionId } as any,
                syncStatus: 'pending',
            });
        } else if (link.syncStatus === 'removed') {
            // La publicación anterior se cerró (definitivo en Mercado Libre): no se reutiliza, se crea una nueva.
            link.externalId = '';
            link.permalink = null as any;
            link.variationId = null as any;
        }

        try {
            const connection = await this.getValidConnectionById(connectionId);

            // Si Synkro ya creó la publicación de este producto en esta cuenta (un intento anterior que quedó a medias) no se crea otra:
            // se actualiza. Que haya otras publicaciones con el mismo SKU no la frena: en Mercado Libre pueden existir varias a propósito.
            if (link.externalId) {
                await this.enlazarPublicacionMeli(product, link, connection, link.externalId);
            } else {
                const categoryId = await this.resolveMeliCategory(product, connection.accessToken);
                const payload = this.buildMeliItemPayload(product, categoryId, await this.variantesVanSeparadasEnMeli(product, categoryId));
                payload.attributes = await this.llevarAListasDeMeli(product, categoryId, payload.attributes);
                let created;
                let sinEsosDatos: string[] = [];
                try {
                    created = await this.meliApi.createItem(connection.accessToken, payload);
                } catch (error: any) {
                    // Mercado Libre rechaza a veces un dato opcional (p. ej. «550 MB/s») y la publicación entera falla por eso:
                    // se reintenta UNA vez sin los atributos que él mismo dice haber omitido (nunca marca, modelo ni SKU).
                    const rechazados = atributosRechazadosPorMeli(this.describeApiError(error));
                    const reintento = sinAtributosRechazados(payload.attributes ?? [], rechazados);
                    if (!reintento.quitados.length) throw error;
                    created = await this.meliApi.createItem(connection.accessToken, { ...payload, attributes: reintento.atributos });
                    sinEsosDatos = reintento.quitados;
                }

                // El ítem ya existe en Mercado Libre: se anota ya, para que un fallo posterior no lo deje huérfano (un reintento lo duplicaría).
                link.externalId = created.id;
                link.permalink = created.permalink;
                await this.listingLinkRepository.save(link);

                // Una publicación nueva sin texto propio sale con el de su ficha HTML; las que ya existen en el canal no se reemplazan.
                const description = descripcionDeTexto(product);
                let avisoDescripcion: string | null = null;
                if (description) {
                    try {
                        await this.meliApi.setItemDescription(connection.accessToken, created.id, description);
                    } catch (error: any) {
                        avisoDescripcion = `Publicado, pero la descripción no se pudo enviar: ${this.describeApiError(error)}`.slice(0, 500);
                    }
                }

                link.syncStatus = 'published';
                link.lastStockSynced = product.stock;
                link.lastPriceSynced = product.price;
                link.lastSyncedAt = new Date();
                const avisoDeDatos = sinEsosDatos.length ? `Publicado sin estos datos que Mercado Libre rechazó: ${sinEsosDatos.join(', ')}. Corrígelos en la ficha y se enviarán después.` : null;
                link.lastError = ([avisoDeDatos, avisoDescripcion].filter(Boolean).join(' · ') || null) as any;

                // Keep the product's quick-view fields in sync with reality
                product.marketplaceIds = { ...(product.marketplaceIds || {}), mercadolibre: created.id };
                product.status = 'synced';
                await this.productRepository.save(product);
            }
        } catch (error: any) {
            link.syncStatus = 'error';
            link.lastError = this.describeApiError(error);
            await this.listingLinkRepository.save(link);
            await this.notifications.notify(userId, {
                type: 'publish-error',
                severity: 'error',
                title: `No se pudo publicar ${product.name} en Mercado Libre`,
                body: link.lastError,
                marketplace: 'mercadolibre',
                meta: { productId, sku: product.sku },
            });
            throw error;
        }

        await this.notifications.notify(userId, {
            type: 'publish',
            severity: 'success',
            title: `${product.name} ya está publicado en Mercado Libre`,
            body: `Publicación ${link.externalId} activa con ${product.stock} unidades.`,
            marketplace: 'mercadolibre',
            meta: { productId, sku: product.sku, permalink: link.permalink },
        });

        return this.listingLinkRepository.save(link);
    }

    /**
     * Enlaza el producto con una publicación que ya existe en Mercado Libre y la deja al día (descripción, atributos, stock y precio),
     * en vez de crear otra. Lo que Mercado Libre no deja cambiar en una publicación con ventas se anota sin cortar el resto.
     */
    private async enlazarPublicacionMeli(product: Product, link: ListingLink, connection: MarketplaceConnection, itemId: string): Promise<void> {
        const token = connection.accessToken;
        const { items } = await this.meliApi.getItems(token, [itemId]);
        const item = items[0];
        if (!item) throw new NotFoundException(`La publicación ${itemId} no existe en esa cuenta de Mercado Libre.`);
        if (item.seller_id != null && String(item.seller_id) !== String(connection.externalUserId)) {
            throw new BadRequestException(`La publicación ${itemId} no pertenece a esa cuenta de Mercado Libre.`);
        }

        const avisos: string[] = [];
        const intentar = async (que: string, fn: () => Promise<unknown>) => {
            try { await fn(); } catch (error: any) {
                const motivo = this.describeApiError(error);
                // «Producto repetido»: los atributos que se reenvían ya describen a esta publicación (Mercado Libre los ve como el mismo producto), no es un fallo.
                if (que === 'atributos' && /repeated user-product|user product was duplicated/i.test(motivo)) return;
                avisos.push(`${que}: ${motivo}`);
            }
        };
        const descripcion = descripcionParaActualizar(product);
        // Una publicación recién creada aún no tiene descripción: se crea; si ya la tiene, se reemplaza.
        if (descripcion) {
            await intentar('descripción', async () => {
                try { await this.meliApi.updateItemDescription(token, itemId, descripcion); }
                catch { await this.meliApi.setItemDescription(token, itemId, descripcion); }
            });
        }
        // Solo los atributos que cambian: reenviar los que la publicación ya tiene hace que Mercado Libre la vea como un producto repetido.
        const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
        const tiene = new Map<string, string>((item.attributes ?? []).map((a: any) => [String(a?.id), norm(a?.value_name)]));
        // El modelo de una publicación que ya existe no se cambia aquí (Mercado Libre podría verla como otro producto).
        const distintos = this.atributosParaMeli(product).filter((a) => !(a.id === 'MODEL' && tiene.get('MODEL')) && tiene.get(a.id) !== norm(a.value_name));
        if (distintos.length) await intentar('atributos', () => this.meliApi.updateItemAttributes(token, itemId, distintos));
        if (!(item.variations?.length)) {
            await intentar('stock y precio', () => this.meliApi.updateItem(token, itemId, { available_quantity: product.stock, price: Number(product.price) }));
        }

        link.externalId = itemId;
        link.permalink = item.permalink ?? link.permalink;
        link.syncStatus = 'published';
        link.lastStockSynced = product.stock;
        link.lastPriceSynced = product.price;
        link.lastSyncedAt = new Date();
        link.lastError = (avisos.length ? `Enlazada con la publicación existente ${itemId}. No se pudo actualizar — ${avisos.join('; ')}`.slice(0, 500) : null) as any;
        await this.listingLinkRepository.save(link);

        product.marketplaceIds = { ...(product.marketplaceIds || {}), mercadolibre: itemId };
        product.status = 'synced';
        await this.productRepository.save(product);
    }

    /**
     * Enlaza a mano un producto con una publicación que ya existe en su cuenta de Mercado Libre (por ejemplo una que se creó sin SKU)
     * y la actualiza con los datos del producto. No crea nada nuevo.
     */
    async linkExistingMeliListing(scope: SyncScope, productId: string, connectionId: string, itemId: string): Promise<ListingLink> {
        const product = await this.findScopedProduct(scope, productId);
        const connection = await this.getValidConnectionById(connectionId);
        if (connection.marketplace !== 'mercadolibre') throw new BadRequestException('Esa cuenta no es de Mercado Libre.');
        const enOtro = await this.listingLinkRepository.findOne({ where: { externalId: itemId, marketplace: 'mercadolibre' }, relations: { product: true } });
        if (enOtro && enOtro.product?.id !== product.id) throw new ConflictException(`La publicación ${itemId} ya está enlazada a otro producto.`);

        let link = await this.listingLinkRepository.findOne({ where: { product: { id: product.id }, connection: { id: connectionId } } });
        if (!link) {
            link = this.listingLinkRepository.create({ marketplace: 'mercadolibre', externalId: itemId, product, connection: { id: connectionId } as any, syncStatus: 'pending' });
        }
        await this.enlazarPublicacionMeli(product, link, connection, itemId);
        return link;
    }

    /** Camino completo de una categoría de Mercado Libre («Hogar › Cocina › Pinzas de cocina»). */
    async meliCategoryPath(categoryId: string): Promise<string> {
        try {
            const c = await this.meliApi.getCategory(categoryId);
            const ruta = (c.path_from_root ?? []).map((x) => x.name).join(' › ');
            return ruta || c.name || categoryId;
        } catch {
            return categoryId;
        }
    }

    /** Categorías de Mercado Libre recomendadas para un producto (hasta `max`), con su camino, para que la persona elija. */
    async suggestMeliCategories(consultas: string[], accessToken?: string, max = 5): Promise<{ id: string; path: string }[]> {
        const ids: string[] = [];
        for (const frase of consultas) {
            const halladas = await this.meliApi.predictCategories(accessToken, frase.slice(0, 60), 3).catch(() => [] as string[]);
            for (const id of halladas) if (!ids.includes(id)) ids.push(id);
            if (ids.length >= max) break;
        }
        return Promise.all(ids.slice(0, max).map(async (id) => ({ id, path: await this.meliCategoryPath(id) })));
    }

    /** La pone el módulo de IA: elige una categoría de Mercado Libre y comprueba que corresponda al producto. */
    elegirCategoriaMeliConIA?: (product: Product) => Promise<{ id: string | null; motivo?: string }>;

    /**
     * Resolves a REAL category id for the configured site (e.g. MPE for Perú).
     * Prefers the one stored by AI Phase A; if it's missing or belongs to
     * another site (e.g. demo seeds with MLA ids), falls back to Mercado
     * Libre's official category predictor based on the listing title.
     */
    async resolveMeliCategory(product: Product, accessToken?: string): Promise<string> {
        const site = process.env.MELI_SITE_ID || 'MPE';
        const stored: string | undefined =
            (product.marketplaceIds as any)?.mercadolibre_category_id ||
            (product.aiAttributes as any)?.mercadolibre_category_id;

        if (stored && stored.startsWith(site)) {
            return stored;
        }

        // La que adivina Mercado Libre por el título se verifica: una categoría de otro tipo de producto acaba con la publicación bloqueada.
        if (this.elegirCategoriaMeliConIA) {
            const elegida = await this.elegirCategoriaMeliConIA(product);
            if (elegida.id) return elegida.id;
            throw new BadRequestException(`No encontré en Mercado Libre una categoría que corresponda a este producto (${elegida.motivo ?? 'ninguna candidata encaja'}). Elígela antes de publicar.`);
        }

        const title = (product.aiTitle || product.name).slice(0, 60);
        const predicted = await this.meliApi.predictCategory(accessToken, title);
        if (!predicted) {
            throw new BadRequestException(
                'No se pudo determinar la categoría de Mercado Libre para este producto. Revisa el título o asigna la categoría manualmente.',
            );
        }
        return predicted;
    }

    /**
     * Maps an internal product (+ its AI-generated content) to the payload
     * Mercado Libre expects.
     */
    /**
     * Una publicación en Falabella que no pudo enviarse (límite de llamadas agotado tras varios intentos, error de
     * Falabella, requisitos sin cumplir) queda a la vista con su motivo, en vez de desaparecer sin avisar.
     */
    async marcarPublicacionFallida(productId: string, connectionId: string, userId: string, motivo: string): Promise<void> {
        const product = await this.productRepository.findOne({ where: { id: productId } });
        if (!product) return;
        let link = await this.listingLinkRepository.findOne({ where: { product: { id: productId }, connection: { id: connectionId } } });
        if (!link) {
            link = this.listingLinkRepository.create({ marketplace: 'falabella', externalId: product.sku, product, connection: { id: connectionId } as any });
        }
        if (link.syncStatus === 'published') return; // ya está en vivo: un envío repetido que falla no lo cambia
        link.syncStatus = 'error';
        link.lastError = motivo.slice(0, 500);
        await this.listingLinkRepository.save(link);
        await this.notifications.notify(userId, {
            type: 'publish-error',
            severity: 'error',
            title: `No se pudo publicar ${product.sku} en Falabella`,
            body: motivo.slice(0, 300),
            marketplace: 'falabella',
            meta: { productId, connectionId },
        });
    }

    /** Guarda un producto tal como está (lo usan los flujos que lo completan con IA). */
    async saveProduct(product: Product): Promise<Product> {
        return this.productRepository.save(product);
    }

    /**
     * Mercado Libre solo acepta, en un atributo de lista (color principal…), una de las opciones de su lista: «Verde Olivo» se rechaza con
     * «item values [(null:Verde Olivo)]». Se lleva cada valor a la opción válida: primero el ajuste que la persona confirmó, si no la más cercana.
     * Si no hay ninguna, se deja como está (el canal dirá qué falta). Si Mercado Libre no responde, se envía tal cual.
     */
    private async llevarAListasDeMeli(product: Product, categoryId: string, atributos: { id: string; value_name: string }[]) {
        let definiciones: any[];
        try { definiciones = await this.meliApi.getCategoryAttributes(categoryId); } catch { return atributos; }
        return atributos.map((a) => {
            const d = (definiciones ?? []).find((x: any) => String(x?.id) === a.id);
            const opciones = (Array.isArray(d?.values) ? d.values : []).map((v: any) => String(v?.name ?? '')).filter(Boolean);
            if (!d || d.value_type !== 'list' || !opciones.length) return a;
            const valor = valorConAjuste({
                canal: 'mercadolibre', atributos: product.aiAttributes as any, atributo: String(d.name ?? a.id), valor: a.value_name, opciones,
                automatico: (v, o) => opcionCercanaDeLista(v, o),
            });
            return valor ? { ...a, value_name: valor } : a;
        });
    }

    /** Atributos que se envían a Mercado Libre para un producto: marca, modelo y los que completó la IA. */
    atributosParaMeli(product: Product): { id: string; value_name: string }[] {
        const brand = (product.aiAttributes as any)?.brand || 'Genérica';
        // En una familia, el color o la talla de ESTA variante mandan sobre los del molde del grupo, y el modelo es el del grupo.
        const delCanal = atributosConVariante((((product.aiAttributes as any)?.mercadolibre_attributes ?? {}) as Record<string, unknown>), product.variantValues);
        return [
            { id: 'BRAND', value_name: brand },
            { id: 'MODEL', value_name: modeloParaMeli(product, delCanal) },
            // El SKU viaja en la publicación, como dato del producto.
            { id: 'SELLER_SKU', value_name: product.sku },
            ...Object.entries(delCanal)
                .filter(([id, valor]) => id !== 'BRAND' && id !== 'MODEL' && id !== 'SELLER_SKU' && !medidaInvalidaMeli(id, String(valor ?? '')) && valor !== null && valor !== undefined && String(valor).trim() !== '')
                .map(([id, valor]) => ({ id, value_name: conUnidadMeli(id, String(valor)) })),
        ];
    }

    /**
     * ¿La categoría de Mercado Libre NO admite alguno de los ejes del grupo como variación (por ejemplo el tamaño de cama en Edredones)?
     * Entonces cada variante se publica como producto propio y debe llevar su etiqueta en el nombre. Si no se puede saber, se publica como siempre.
     */
    private async variantesVanSeparadasEnMeli(product: Product, categoryId: string): Promise<boolean> {
        const ejes = (product.group?.axes ?? []) as EjeSynkro[];
        if (!product.group || !ejes.length) return false;
        try {
            const admitidos = await this.ejesDeVariacionMeli(categoryId);
            return revisarCompatibilidad(ejes, { canal: 'mercadolibre', categoryId, admite: admitidos.length > 0, ejes: admitidos }).publicaComo === 'separadas';
        } catch {
            return false;
        }
    }

    private buildMeliItemPayload(product: Product, categoryId: string, separadas = false): MeliItemPayload {
        // ML builds the final title from family_name + attributes (max 60 chars)
        // Las variantes de un grupo comparten el MISMO nombre de familia (sin color: Mercado Libre agrega el de cada una) y así quedan juntas.
        // Si la categoría no admite uno de sus ejes, salen como publicaciones separadas y cada una lleva su etiqueta («… - King»).
        const valoresDelGrupo = (product.group?.axes ?? []).flatMap((e) => e.values);
        const familyName = product.group
            ? (separadas
                ? tituloDeVariante(product.group.name || product.aiTitle || product.name, etiquetaDe(product.variantValues ?? {}, product.group.axes ?? []), valoresDelGrupo, 60)
                    ?? nombreDeFamilia(product.group.name || product.aiTitle || product.name, valoresDelGrupo)
                : nombreDeFamilia(product.group.name || product.aiTitle || product.name, valoresDelGrupo))
            : (product.aiTitle || product.name).slice(0, 60);

        return {
            family_name: familyName,
            category_id: categoryId,
            price: Number(product.price),
            currency_id: process.env.MELI_CURRENCY_ID || monedaPorDefecto(),
            available_quantity: product.stock,
            condition: 'new',
            listing_type_id: process.env.MELI_LISTING_TYPE_ID || 'gold_special',
            pictures: (product.images || []).map(img => ({ source: img.url })),
            // BRAND y MODEL son lo mínimo que pide Mercado Libre; se suman los datos que la categoría pide y la IA completó.
            attributes: this.atributosParaMeli(product),
        };
    }

    // ─────────────────────────────────────────────────────────────
    // Falabella: publicación por lotes
    // ─────────────────────────────────────────────────────────────

    /** Categorías de Falabella donde se puede publicar, filtradas por texto. */
    async searchFalabellaCategories(scope: SyncScope, term: string, connectionId?: string): Promise<FalabellaCategory[]> {
        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        const encontradas = await this.falabellaApi.searchCategories(this.credentialsOf(connection), term);
        const bloqueadas = await this.bloqueadas?.idsDe(scope.storeId) ?? new Set<string>();
        return encontradas.filter((c) => !bloqueadas.has(String(c.id)));
    }

    /** La categoría de Falabella de cada variante de un grupo: cuántas no tienen, cuántas usan cada una y cuál conviene dar a las que faltan. Solo consulta. */
    async estadoDeCategoriaDeGrupo(scope: SyncScope, groupId: string) {
        const variantes = await this.productRepository.find({ where: { group: { id: groupId }, store: { id: scope.storeId } } as any });
        if (!variantes.length) throw new NotFoundException('No se encontró ese grupo de variantes en esta tienda.');
        const enlaces = await this.listingLinkRepository.find({
            where: { marketplace: 'falabella', product: { id: In(variantes.map(v => v.id)) } },
            relations: { product: true },
        });
        const enFalabella = new Set(enlaces.filter(l => ['published', 'paused', 'pending'].includes(l.syncStatus)).map(l => l.product.id));
        const items = variantes.map(v => ({ id: v.id, categoria: this.categoriaFalabella(v) != null ? String(this.categoriaFalabella(v)) : null, publicada: enFalabella.has(v.id) }));
        const plan = planDeUnificacion(items);
        // Cuántas se alinearían con un clic: las que no tienen y las que tienen otra pero nunca se enviaron; las ya publicadas con otra no se tocan.
        return { ...estadoDeCategoriaDeGrupo(items), porAsignar: plan.asignar.length, porIgualar: plan.igualar.length, distintasPublicadas: plan.distintasPublicadas.length };
    }

    /**
     * Da una categoría de Falabella SOLO a las variantes del grupo que no tienen ninguna. No toca las que ya la tienen (las publicadas
     * conservan la de su ficha en Falabella) ni envía nada al canal.
     */
    async completarCategoriaDeGrupo(scope: SyncScope, groupId: string, categoryId?: string, connectionId?: string) {
        const estado = await this.estadoDeCategoriaDeGrupo(scope, groupId);
        const categoria = String(categoryId ?? estado.recomendada ?? '').trim();
        if (!categoria) throw new BadRequestException('No hay una categoría que usar: elígela en «Preparar para Falabella».');
        // Una categoría que Falabella ya no tiene como final no sirve: se comprueba contra su árbol actual.
        const valida = await this.describeFalabellaCategory(scope, categoria, connectionId);
        if (!valida.valida) throw new BadRequestException(`La categoría ${categoria} ya no existe en Falabella: elige otra en «Preparar para Falabella».`);
        const variantes = await this.productRepository.find({ where: { group: { id: groupId }, store: { id: scope.storeId } } as any });
        const r = await this.unificarCategoriasDeFamilia(variantes, { canal: 'falabella', categoryId: categoria });
        return { asignadas: r.asignadas, igualadas: r.igualadas, distintasPublicadas: r.distintasPublicadas, categoryId: categoria, ruta: valida.path ?? null };
    }

    /**
     * Deja a las variantes de un grupo con el mismo contenido común (marca, ficha HTML, descripción en texto) que se decidió para
     * `origenId`. Solo se igualan las que aún no están en Falabella; las ya publicadas se avisan en `publicadasDistintas`.
     */
    async igualarContenidoDeFamilia(
        familia: Product[],
        origenId: string,
        comun: ContenidoComun,
        canal = 'falabella',
    ): Promise<{ igualadas: number; publicadasDistintas: string[] }> {
        if (familia.length < 2) return { igualadas: 0, publicadasDistintas: [] };
        const enCanal = await this.variantesEnCanal(familia, canal);
        const plan = planDeContenidoComun(
            familia.map((p) => ({
                id: p.id,
                publicada: enCanal.has(p.id),
                brand: (p.aiAttributes as any)?.brand ?? null,
                descriptionHtml: (p.aiAttributes as any)?.descriptionHtml ?? null,
                aiDescription: p.aiDescription ?? null,
            })),
            origenId,
            comun,
        );
        for (const cambio of plan.actualizar) {
            const p = familia.find((x) => x.id === cambio.id);
            if (!p) continue;
            const atributos: Record<string, any> = { ...((p.aiAttributes as any) || {}) };
            if (cambio.brand !== undefined) atributos.brand = cambio.brand;
            if (cambio.descriptionHtml !== undefined) atributos.descriptionHtml = cambio.descriptionHtml;
            p.aiAttributes = atributos as any;
            if (cambio.aiDescription !== undefined) p.aiDescription = cambio.aiDescription;
            await this.productRepository.save(p);
        }
        return { igualadas: plan.actualizar.length, publicadasDistintas: plan.publicadasDistintas };
    }

    /** Qué variantes de la familia ya están en ese canal (publicadas, pausadas o enviándose): su categoría allá no se puede cambiar. */
    private async variantesEnCanal(familia: Product[], canal: string): Promise<Set<string>> {
        if (!familia.length) return new Set();
        const enlaces = await this.listingLinkRepository.find({
            where: { marketplace: canal, product: { id: In(familia.map(p => p.id)) } },
            relations: { product: true },
        });
        return new Set(enlaces.filter(l => ['published', 'paused', 'pending'].includes(l.syncStatus)).map(l => l.product.id));
    }

    private ponerCategoriaDeCanal(p: Product, canal: string, categoria: string): void {
        p.marketplaceIds = { ...((p.marketplaceIds as any) || {}), [`${canal}_category_id`]: categoria } as any;
        const atributos: Record<string, any> = { ...((p.aiAttributes as any) || {}) };
        // Si la categoría también estaba anotada en los atributos, no se deja la vieja.
        if (atributos[`${canal}_category_id`] !== undefined) atributos[`${canal}_category_id`] = categoria;
        if (canal === 'falabella') delete atributos._categoriaDudosa;
        p.aiAttributes = atributos as any;
    }

    /**
     * Un producto con variantes tiene UNA sola categoría por canal. Deja a todas las variantes con la misma: la que ya usan las variantes
     * publicadas (o la más usada), o la indicada. Las que no tienen y las que aún no se enviaron con otra se alinean; las ya publicadas con
     * otra conservan la de su ficha (el canal no deja cambiarla). No envía nada a ningún canal.
     */
    async unificarCategoriasDeFamilia(familia: Product[], opciones: { canal?: string; categoryId?: string } = {}): Promise<{ asignadas: number; igualadas: number; distintasPublicadas: number }> {
        const total = { asignadas: 0, igualadas: 0, distintasPublicadas: 0 };
        if (familia.length < 2) return total;
        const canales = opciones.canal
            ? [opciones.canal.toLowerCase()]
            : [...new Set(familia.flatMap(p => Object.keys(categoriasElegidas(p.marketplaceIds as any, p.aiAttributes as any))))];
        for (const canal of canales) {
            const enCanal = await this.variantesEnCanal(familia, canal);
            const plan = planDeUnificacion(
                familia.map(p => ({ id: p.id, categoria: categoriasElegidas(p.marketplaceIds as any, p.aiAttributes as any)[canal] ?? null, publicada: enCanal.has(p.id) })),
                opciones.categoryId,
            );
            if (!plan.categoria) continue;
            for (const p of familia.filter(v => plan.asignar.includes(v.id) || plan.igualar.includes(v.id))) {
                this.ponerCategoriaDeCanal(p, canal, plan.categoria);
                await this.productRepository.save(p);
            }
            total.asignadas += plan.asignar.length;
            total.igualadas += plan.igualar.length;
            total.distintasPublicadas += plan.distintasPublicadas.length;
        }
        return total;
    }

    /** La categoría que ya usa la familia en un canal (la de las variantes publicadas o la más usada); null si ninguna tiene. */
    async categoriaDeFamilia(familia: Product[], canal: string): Promise<string | null> {
        if (familia.length < 2) return null;
        const enCanal = await this.variantesEnCanal(familia, canal);
        return planDeUnificacion(familia.map(p => ({ id: p.id, categoria: categoriasElegidas(p.marketplaceIds as any, p.aiAttributes as any)[canal] ?? null, publicada: enCanal.has(p.id) }))).categoria;
    }

    /** Vuelve a pedir el árbol de categorías a Falabella, saltándose el caché. */
    async refreshFalabellaCategories(scope: SyncScope, connectionId?: string) {
        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        const categorias = await this.falabellaApi.refrescarCategorias(this.credentialsOf(connection));
        return { total: categorias.length, message: `Categorías actualizadas: ${categorias.length} categorías finales.` };
    }

    /** Nombre y ruta de una categoría guardada, o que ya no existe en Falabella. */
    async describeFalabellaCategory(scope: SyncScope, categoryId: string, connectionId?: string) {
        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        return this.falabellaApi.describirCategoria(this.credentialsOf(connection), categoryId);
    }

    /**
     * Productos de la tienda cuya categoría de Falabella guardada ya no existe como categoría final en el árbol actual.
     * Solo consulta: no cambia nada. Agrupados por categoría para corregirlos de a una.
     */
    async obsoleteFalabellaCategories(scope: SyncScope, connectionId?: string) {
        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        const vigentes = new Set((await this.falabellaApi.getCategories(this.credentialsOf(connection))).map(c => c.id));
        const productos = await this.productRepository
            .createQueryBuilder('p')
            .where('p."storeId" = :storeId', { storeId: scope.storeId })
            .andWhere("COALESCE(NULLIF(p.\"marketplaceIds\"->>'falabella_category_id', ''), NULLIF(p.\"aiAttributes\"->>'falabella_category_id', '')) IS NOT NULL")
            .getMany();
        const porCategoria = new Map<string, { id: string; sku: string; name: string }[]>();
        for (const p of productos) {
            const categoria = String(this.categoriaFalabella(p) ?? '');
            if (!categoria || vigentes.has(categoria)) continue;
            porCategoria.set(categoria, [...(porCategoria.get(categoria) ?? []), { id: p.id, sku: p.sku, name: p.name }]);
        }
        const categorias = [...porCategoria.entries()].map(([categoryId, items]) => ({ categoryId, total: items.length, productos: items.slice(0, 50) }));
        return { revisados: productos.length, obsoletos: categorias.reduce((n, c) => n + c.total, 0), categorias };
    }

    /**
     * Datos que pide una categoría, para poder dibujar el formulario:
     * cuáles son obligatorios, cómo se llaman en castellano y qué valores
     * admiten. Se marcan los que la plataforma ya cubre por su cuenta.
     */
    /**
     * ¿Esta categoría de Falabella admite variantes? Las que sí traen campos de variación («…Variant»: color, tamaño…); en las
     * que no, cada variante de un grupo se publica como producto suelto. Solo consulta, no cambia nada.
     */
    async falabellaCategoryVariants(scope: SyncScope, categoryId: string, connectionId?: string) {
        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        const attributes = await this.falabellaApi.getCategoryAttributes(this.credentialsOf(connection), categoryId);
        const campos = camposDeVariacion(attributes);
        const porTallaYColor = campos.length === 0 && variacionPorTallaYColor(attributes);
        return {
            categoryId,
            // Ropa y calzado: varían por talla y color sin campos «…Variant». Falabella los agrupa por ParentSku igual (verificado con los
            // grupos de calzado que ya existen en las cuentas), así que cuentan como categorías que admiten variantes.
            admiteVariantes: campos.length > 0 || porTallaYColor,
            porTallaYColor,
            probablePorTallaYColor: porTallaYColor,
            camposDeVariacion: campos.map(c => ({ name: c.name, label: c.label || c.name, required: c.isMandatory, options: c.options })),
            publicacion: campos.length > 0
                ? 'Las variantes de un grupo se publican juntas bajo un mismo ParentSku.'
                : porTallaYColor
                    ? 'Las variantes de un grupo se publican juntas bajo un mismo ParentSku, por talla y color.'
                    : 'Esta categoría no admite variantes: cada variante se publica como producto suelto.',
        };
    }

    async getFalabellaCategoryFields(scope: SyncScope, categoryId: string, connectionId?: string) {
        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        const attributes = await this.falabellaApi.getCategoryAttributes(this.credentialsOf(connection), categoryId);

        // Todos, no solo los obligatorios: los demás suben la calidad del contenido en Falabella.
        return attributes
            .filter(a => !esAtributoDeSistema(a))
            .map(a => ({
                name: a.name,
                label: a.label || a.name,
                description: a.description,
                inputType: a.inputType,
                options: a.options,
                required: a.isMandatory,
            }))
            .sort((x, y) => Number(y.required) - Number(x.required));
    }

    /**
     * Cambia en Falabella el nombre, la descripción, la marca y los atributos de una ficha que ya está
     * publicada, con lo que tenga el producto ahora. El resultado llega después: Falabella procesa en diferido.
     *
     * Las variantes de un grupo comparten código padre (ParentSku) y Falabella las trata como una familia: si se mandan de a una, el
     * último envío pisa el tamaño o el color de las demás. Por eso, cuando el producto es una variante, se mandan TODAS las fichas
     * publicadas de su familia en esta cuenta juntas, en un solo envío, cada una con SU color y SU tamaño.
     */
    async updateFalabellaContent(scope: SyncScope, productId: string, connectionId?: string) {
        const product = await this.findScopedProduct(scope, productId);
        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        const credentials = this.credentialsOf(connection);

        const familia = await this.familiaDe(scope, productId);
        const miembros = familia.length > 1 ? familia : [product];
        // Con un eje que separa familias (el tamaño), solo las hermanas con el mismo código padre que el pedido son de su familia.
        const delMismoPadre: { sku: string; input: any }[] = [];
        let padreDelPedido: string | undefined;
        const atributosPorCategoria = new Map<string, any[]>();
        const entradas: any[] = [];
        const skus: string[] = [];
        for (const miembro of miembros) {
            const esElPedido = miembro.id === product.id;
            // El enlace de esta cuenta aporta su precio propio y el descuento que Falabella ya muestra: actualizar el contenido no debe quitarlo.
            const enlace = await this.listingLinkRepository.findOne({
                where: { product: { id: miembro.id }, connection: { id: connection.id }, marketplace: 'falabella' },
            });
            // Una hermana que no está publicada en esta cuenta no se manda. «Pendiente» cuenta: ya se envió y Falabella aún no lo confirmó
            // (la ficha ya existe allí); si se dejara fuera, la actualización saldría con una sola variante y la familia quedaría partida.
            if (!esElPedido && (!enlace || !['published', 'paused', 'pending'].includes(enlace.syncStatus))) continue;

            const categoria = this.categoriaFalabella(miembro);
            if (categoria && !atributosPorCategoria.has(String(categoria))) {
                atributosPorCategoria.set(String(categoria), await this.falabellaApi.getCategoryAttributes(credentials, categoria).catch(() => []));
            }
            const resultado = this.toFalabellaInput(miembro, 'active', categoria ? atributosPorCategoria.get(String(categoria)) ?? [] : [], enlace);
            if ('reason' in resultado) {
                if (esElPedido) throw new BadRequestException(`No se puede actualizar la ficha: todavía ${resultado.reason}.`);
                continue; // una hermana incompleta no frena a las demás
            }
            if (esElPedido) padreDelPedido = resultado.input.parentSku;
            delMismoPadre.push({ sku: miembro.sku, input: resultado.input });
        }
        for (const x of delMismoPadre) {
            if (x.input.parentSku !== padreDelPedido) continue; // otra familia (otro tamaño): no se mezcla
            entradas.push(x.input);
            skus.push(x.sku);
        }

        const feedId = await this.falabellaApi.updateProductContent(credentials, entradas, this.falabellaOperatorCode);
        const feed = await this.feedRepository.save(this.feedRepository.create({
            marketplace: 'falabella',
            externalFeedId: feedId,
            action: 'ContentUpdate',
            skus,
            status: 'pending',
            totalRecords: skus.length,
            owner: { id: scope.userId } as any,
            connection: { id: connection.id } as any,
        }));
        await this.syncQueue.add('falabella-feed', { feedRecordId: feed.id, userId: scope.userId }, { delay: 45_000 });
        return {
            message: skus.length > 1
                ? `Actualización enviada a Falabella para las ${skus.length} fichas de la familia a la vez (${skus.join(', ')}). Se procesa en segundo plano y la calidad puede tardar en reflejarse.`
                : 'Actualización enviada a Falabella. Se procesa en segundo plano y la calidad de la ficha puede tardar en reflejarse.',
            feedId,
            skus,
        };
    }

    /**
     * Programa la puesta al día del contenido (nombre, descripción, atributos) en cada canal donde el producto
     * está publicado. Va con un retraso y un identificador por producto y cuenta: varios guardados seguidos
     * se juntan en un solo envío, que respeta los límites de Falabella.
     * Devuelve los canales a los que se enviará.
     */
    async scheduleContentSync(productId: string, delayMs = 45_000): Promise<{ marketplace: string; connectionId: string }[]> {
        const enlaces = await this.listingLinkRepository.find({
            where: { product: { id: productId }, syncStatus: 'published' },
            relations: { connection: true },
        });
        const destinos: { marketplace: string; connectionId: string }[] = [];
        for (const enlace of enlaces) {
            if (!enlace.connection || enlace.connection.status !== 'active') continue;
            if (!['falabella', 'mercadolibre'].includes(enlace.marketplace)) continue;
            await this.syncQueue.add(
                'content-update',
                { productId, connectionId: enlace.connection.id, marketplace: enlace.marketplace },
                { delay: delayMs, jobId: `content-${productId}-${enlace.connection.id}`, removeOnComplete: true, removeOnFail: 50 },
            );
            destinos.push({ marketplace: enlace.marketplace, connectionId: enlace.connection.id });
        }
        return destinos;
    }

    /** Manda el contenido actual de un producto a un canal. Avisa al dueño si no se pudo. */
    async runContentSync(productId: string, connectionId: string, marketplace: string): Promise<{ ok: boolean; message: string }> {
        const product = await this.productRepository.findOne({ where: { id: productId }, relations: { owner: true, store: true } });
        const connection = await this.connectionRepository.findOne({ where: { id: connectionId }, relations: { store: true } });
        if (!product || !connection || connection.status !== 'active') return { ok: false, message: 'El producto o la cuenta ya no están disponibles.' };

        const userId = product.owner?.id ?? connection.owner?.id;
        const scope: SyncScope = { userId, storeId: connection.store?.id ?? product.store?.id ?? '' };
        try {
            if (marketplace === 'falabella') {
                const r = await this.updateFalabellaContent(scope, productId, connectionId);
                return { ok: true, message: r.message };
            }
            if (marketplace === 'mercadolibre') {
                await this.updateMeliContent(productId, connectionId);
                return { ok: true, message: 'Descripción y atributos actualizados en Mercado Libre.' };
            }
            return { ok: false, message: `Canal no soportado: ${marketplace}` };
        } catch (error: any) {
            const motivo = error?.response?.message ?? this.describeApiError(error) ?? error?.message ?? 'error desconocido';
            const texto = Array.isArray(motivo) ? motivo.join(', ') : String(motivo);
            await this.notifications.notify(userId, {
                type: 'publish-error',
                severity: 'error',
                title: `No se pudo actualizar ${product.sku} en ${nombreCanal(marketplace)}`,
                body: texto,
                marketplace,
                meta: { productId, connectionId },
            });
            return { ok: false, message: texto };
        }
    }

    /** Mercado Libre: descripción y atributos. El título no se toca: la mayoría de las publicaciones no lo dejan cambiar con ventas. */
    async updateMeliContent(productId: string, connectionId: string): Promise<void> {
        const product = await this.productRepository.findOne({ where: { id: productId } });
        const link = await this.listingLinkRepository.findOne({
            where: { product: { id: productId }, connection: { id: connectionId }, marketplace: 'mercadolibre', syncStatus: 'published' },
        });
        if (!product || !link?.externalId) throw new NotFoundException('Este producto no está publicado en esa cuenta de Mercado Libre.');
        const connection = await this.getValidConnectionById(connectionId);

        // Mercado Libre solo acepta texto plano (el HTML es para los canales que lo admiten, como Falabella).
        const descripcion = descripcionParaActualizar(product);
        if (descripcion) await this.meliApi.updateItemDescription(connection.accessToken, link.externalId, descripcion);
        await this.meliApi.updateItemAttributes(connection.accessToken, link.externalId, this.atributosParaMeli(product));
        link.lastSyncedAt = new Date();
        link.lastError = null as any;
        await this.listingLinkRepository.save(link);
    }

    /** Marcas del catálogo de Falabella que coinciden con lo escrito. */
    async searchFalabellaBrands(scope: SyncScope, term: string, connectionId?: string): Promise<string[]> {
        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        return this.falabellaApi.searchBrands(this.credentialsOf(connection), term);
    }

    /**
     * Cambia la marca con la que se publica el producto en Falabella. Falabella solo acepta
     * marcas de su catálogo (o «GENERICO»), así que se comprueba aquí y se guarda tal como la escriben ellos.
     */
    async setFalabellaBrand(scope: SyncScope, productId: string, brand: string, connectionId?: string) {
        const product = await this.findScopedProduct(scope, productId);
        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        const indice = await this.falabellaApi.brandsIndex(this.credentialsOf(connection));
        const clave = brand.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
        const canonica = indice.get(clave) ?? (clave === 'generico' ? 'GENERICO' : undefined);
        if (!canonica) {
            throw new BadRequestException(`La marca «${brand.trim()}» no existe en el catálogo de Falabella. Búscala en la lista o usa GENERICO.`);
        }
        product.aiAttributes = { ...((product.aiAttributes as any) || {}), brand: canonica };
        await this.productRepository.save(product);
        return { brand: canonica };
    }

    /** La categoría de Ripley que el producto ya tiene guardada, si tiene. */
    async ripleyCategoryOf(scope: SyncScope, productId: string): Promise<string | null> {
        const product = await this.findScopedProduct(scope, productId);
        const id = String((product.marketplaceIds as any)?.ripley_category_id ?? '').trim();
        return id || null;
    }

    /**
     * Guarda en el producto lo que Ripley exige: la categoría elegida y los valores de sus atributos (ya validados contra las listas
     * de Ripley). Va en datos propios de Ripley, sin tocar lo de otros canales. Si se mandan atributos, reemplazan a los anteriores
     * de Ripley (un valor vacío ya viene quitado). No envía nada a Ripley.
     */
    async saveRipleyPreparation(scope: SyncScope, productId: string, datos: { categoryId?: string; ruta?: string; atributos?: Record<string, string>; contenido?: { name?: string; shortDescription?: string; description?: string } }) {
        const product = await this.findScopedProduct(scope, productId);
        const atributos = ((product.aiAttributes as any) || {}) as Record<string, any>;
        if (datos.atributos) product.aiAttributes = { ...atributos, ripley_attributes: datos.atributos } as any;
        if (datos.contenido) {
            // El nombre de Ripley va en MAYÚSCULAS y con un máximo de 125 caracteres (sus reglas); la descripción corta, en texto plano.
            const propios: Record<string, string> = {};
            const nombre = String(datos.contenido.name ?? '').replace(/\s+/g, ' ').trim().toLocaleUpperCase('es').slice(0, 125);
            const corta = String(datos.contenido.shortDescription ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
            if (nombre) propios.name = nombre;
            if (corta) propios.shortDescription = recortarTexto(corta, MAX_DESCRIPCION_CORTA);
            // La descripción completa de Ripley es una ficha HTML (la estándar de la agencia): va aparte de la de los demás canales.
            const completa = String(datos.contenido.description ?? '').trim().slice(0, 30000);
            if (completa) propios.description = completa;
            const actuales = (((product.aiAttributes as any) || {}) as Record<string, any>).ripley ?? {};
            product.aiAttributes = { ...((product.aiAttributes as any) || {}), ripley: { ...actuales, ...propios } } as any;
        }
        if (datos.categoryId) {
            product.marketplaceIds = { ...((product.marketplaceIds as any) || {}), ripley_category_id: datos.categoryId, ...(datos.ruta ? { ripley_category_path: datos.ruta } : {}) } as any;
        }
        await this.productRepository.save(product);
        return { saved: true, categoryId: datos.categoryId ?? (product.marketplaceIds as any)?.ripley_category_id ?? null, atributos: Object.keys(datos.atributos ?? (atributos.ripley_attributes ?? {})).length };
    }

    /**
     * Guarda la marca con la que el producto se publicará en Ripley (ya validada contra su catálogo). Va en los datos propios de
     * Ripley y no pisa la marca general ni la de otros canales. No envía nada a Ripley.
     */
    async setRipleyBrand(scope: SyncScope, productId: string, brand: string) {
        const product = await this.findScopedProduct(scope, productId);
        const atributos = ((product.aiAttributes as any) || {}) as Record<string, any>;
        product.aiAttributes = { ...atributos, ripley: { ...(atributos.ripley ?? {}), brand } } as any;
        await this.productRepository.save(product);
        return { brand };
    }

    /**
     * Guarda en un producto lo que Falabella exige y el sistema no puede
     * deducir solo: la categoría, las medidas del paquete y los atributos
     * propios de esa categoría.
     *
     * Va por su propio endpoint y no por la edición normal del producto
     * porque son datos de un canal concreto; mezclarlos con los campos
     * generales obligaría a que todo producto los conociera.
     */
    async prepareFalabellaProduct(
        scope: SyncScope,
        productId: string,
        datos: {
            categoryId: string;
            packageWidth: number;
            packageLength: number;
            packageHeight: number;
            packageWeight: number;
            attributes?: Record<string, string>;
        },
    ) {
        const product = await this.findScopedProduct(scope, productId);

        product.packageWidth = datos.packageWidth;
        product.packageLength = datos.packageLength;
        product.packageHeight = datos.packageHeight;
        product.packageWeight = datos.packageWeight;
        product.marketplaceIds = {
            ...((product.marketplaceIds as any) || {}),
            falabella_category_id: datos.categoryId,
        };
        const anteriores: Record<string, any> = { ...((product.aiAttributes as any) || {}) };
        // Se conservan los atributos que ya tuviera: la IA pudo generar
        // algunos y no hay por qué perderlos al completar los de Falabella.
        product.aiAttributes = {
            // El valor que la persona acaba de escribir reemplaza a cualquier escritura equivalente ya guardada (Gramaje / gramaje).
            ...fusionarAtributos((product.aiAttributes as any) || {}, datos.attributes || {}),
            // Una persona eligió esta categoría: se respeta y deja de marcarse como dudosa.
            _categoriaManual: String(datos.categoryId),
        };
        delete (product.aiAttributes as any)._categoriaDudosa;
        // Un dato que la persona acaba de llenar o cambiar se envía aunque antes se hubiera anotado que «no aplica».
        // El diálogo manda todos los campos con valor en cada guardado: los que siguen igual no cuentan, o un atributo
        // que de verdad no aplica volvería a enviarse (y a rechazarse) cada vez.
        const llenados = new Set(
            Object.entries(datos.attributes || {})
                .filter(([k, v]) => String(v ?? '').trim() !== '' && String(this.buscarAtributo(anteriores, k) ?? '').trim() !== String(v).trim())
                .map(([k]) => claveDeAtributo(k)),
        );
        const noAplica = (product.aiAttributes as any)._noAplica;
        if (Array.isArray(noAplica) && llenados.size) (product.aiAttributes as any)._noAplica = noAplica.filter((k: string) => !llenados.has(claveDeAtributo(k)));
        // Quien guarda las medidas las está revisando: dejan de estar marcadas como estimadas.
        const previo = (product.aiAttributes as any).estimated;
        if (previo) (product.aiAttributes as any).estimated = { ...previo, measures: false };

        await this.productRepository.save(product);
        // Si ya está publicado, los datos nuevos (medidas, atributos) se envían solos a Falabella.
        void this.scheduleContentSync(product.id).catch(() => undefined);

        // Se comprueba con las reglas reales de publicación: así el usuario
        // sabe en el momento si el producto ya puede salir o le falta algo.
        const credentials = await this.resolveConnection(scope.storeId, 'falabella')
            .then(c => this.credentialsOf(c))
            .catch(() => null);
        let listo = true;
        let motivo: string | undefined;
        if (credentials) {
            const attrs = await this.falabellaApi
                .getCategoryAttributes(credentials, datos.categoryId)
                .catch(() => []);
            const resultado = this.toFalabellaInput(product, 'active', attrs);
            if ('reason' in resultado) {
                listo = false;
                motivo = resultado.reason;
            }
        }

        return {
            message: listo
                ? 'Producto listo para publicar en Falabella.'
                : `Guardado, pero todavía ${motivo}.`,
            listo,
            motivo,
        };
    }

    /** La categoría de Falabella asignada al producto, si la tiene. */
    categoriaFalabella(product: Product): string | number | undefined {
        const marketplaceIds = (product.marketplaceIds as any) || {};
        const attributes = (product.aiAttributes as any) || {};
        return marketplaceIds.falabella_category_id ?? attributes.falabella_category_id;
    }

    /**
     * Se llama cuando Falabella aprueba una ficha: la categoría aprende las palabras del producto. Lo registra el
     * servicio de preparación de Falabella (vive en el módulo de IA, que depende de este).
     */
    alAprobarseUnaFicha?: (product: Product) => Promise<void>;

    /** Falabella aprobó la ficha: la duda sobre su categoría se acaba y la categoría aprende (solo la primera vez). */
    private async registrarAprobacion(product: Product): Promise<void> {
        const categoria = this.categoriaFalabella(product);
        if (!categoria) return;
        const atributos: Record<string, any> = { ...((product.aiAttributes as any) || {}) };
        if (String(atributos._categoriaAprobada) === String(categoria)) return;
        atributos._categoriaAprobada = String(categoria);
        delete atributos._categoriaDudosa;
        await this.productRepository.update(product.id, { aiAttributes: atributos } as any);
        product.aiAttributes = atributos as any;
        void this.alAprobarseUnaFicha?.(product).catch(() => undefined);
    }

    /**
     * Falabella rechazó la ficha por reglas que solo cumple otro tipo de producto: la categoría estaba mal. Se anota como
     * mala para este producto y se quita, así al volver a publicar se elige otra distinta.
     */
    private async descartarCategoria(product: Product): Promise<void> {
        const categoria = this.categoriaFalabella(product);
        if (!categoria) return;
        const atributos: Record<string, any> = { ...((product.aiAttributes as any) || {}) };
        const malas = new Set<string>((atributos._categoriasMalas?.falabella ?? []).map(String));
        malas.add(String(categoria));
        atributos._categoriasMalas = { ...(atributos._categoriasMalas ?? {}), falabella: [...malas].slice(-10) };
        atributos._categoriaDudosa = { id: null, motivo: 'Falabella rechazó la categoría anterior porque no corresponde al producto' };
        delete atributos.falabella_category_id;
        delete atributos._categoriaVerificada;
        delete atributos._categoriaManual;
        delete atributos._categoriaAprobada;
        const ids: Record<string, any> = { ...((product.marketplaceIds as any) || {}) };
        delete ids.falabella_category_id;
        await this.productRepository.update(product.id, { aiAttributes: atributos, marketplaceIds: ids } as any);
        product.aiAttributes = atributos as any;
        product.marketplaceIds = ids as any;
    }

    /** Avisa de los productos que se quedaron sin categoría de Falabella segura: hay que elegirla en la Ficha. */
    async avisarProductosPorRevisar(userId: string, items: { sku: string; motivo: string }[]): Promise<void> {
        if (!items.length) return;
        await this.notifications.notify(userId, {
            type: 'publish-error',
            severity: 'warning',
            title: `${items.length} ${items.length === 1 ? 'producto necesita' : 'productos necesitan'} que elijas su categoría de Falabella`,
            body: items.slice(0, 5).map(i => `${i.sku}: ${i.motivo}`).join(' · ').slice(0, 300) + (items.length > 5 ? ` … y ${items.length - 5} más` : ''),
            marketplace: 'falabella',
            meta: { skus: items.map(i => i.sku).slice(0, 50) },
        });
    }

    /** Código de operador: identifica el país. 'fape' es Perú, 'facl' Chile. */
    get falabellaOperatorCode(): string {
        return process.env.FALABELLA_OPERATOR_CODE || 'fape';
    }

    /**
     * Traduce un producto interno al formato de Falabella, o explica por qué
     * no se puede publicar.
     *
     * Se comprueba antes de enviar y no después porque para el usuario el
     * lote es una sola acción: es mejor decirle "a estos 3 productos les
     * faltan las medidas" que mandar 500 y devolverle errores sueltos
     * imposibles de interpretar.
     */
    toFalabellaInput(
        product: Product,
        status: 'active' | 'inactive' = 'active',
        categoryAttributes: FalabellaAttribute[] = [],
        enlace?: PreciosDelEnlace | null,
    ): { input: FalabellaProductInput } | { reason: string } {
        // Precio y descuento de ESTA cuenta: el que se fijó para el canal, el del producto o, como último recurso, el que el canal ya tiene.
        const precios = preciosParaCanal(product, enlace);
        // Los valores de ESTA variante (Color: Negro) ganan a los del molde del grupo (color: Azul).
        const attributes = atributosConVariante((product.aiAttributes as any) || {}, product.variantValues);
        const marketplaceIds = (product.marketplaceIds as any) || {};

        if (product.price === null || product.price === undefined) {
            return { reason: 'no tiene precio' };
        }

        const category = marketplaceIds.falabella_category_id ?? attributes.falabella_category_id;
        if (!category) {
            return { reason: 'no tiene categoría de Falabella asignada' };
        }

        // Falabella usa estas medidas para calcular el envío que paga el
        // comprador. Inventarlas tendría consecuencias reales, así que si
        // faltan el producto no se envía.
        const width = product.packageWidth ?? attributes.packageWidth;
        const length = product.packageLength ?? attributes.packageLength;
        const height = product.packageHeight ?? attributes.packageHeight;
        const weight = product.packageWeight ?? attributes.packageWeight;
        if (!width || !length || !height || !weight) {
            return { reason: 'le faltan las medidas o el peso del paquete' };
        }

        // La ficha HTML estándar de la agencia manda; sin ella, la descripción redactada o la original.
        const description = String(attributes.descriptionHtml || product.aiDescription || product.description || '').slice(0, 25000);
        if (!description || description.trim().length < 6) {
            return { reason: 'la descripción es demasiado corta (Falabella pide 6 caracteres como mínimo)' };
        }

        // Cada categoria exige atributos propios. Los que ya cubrimos con
        // campos fijos no se piden otra vez; del resto, si falta alguno
        // obligatorio se dice cual, en lugar de mandar el lote y que
        // Falabella lo rechace despues sin que nadie entienda por que.
        const faltantes: string[] = [];
        const propios: Record<string, string> = {};

        const noAplican = atributosQueNoAplican(attributes);
        const aprendidos = atributosObligatoriosAprendidos(attributes);
        for (const attribute of categoryAttributes) {
            if (esAtributoDeSistema(attribute)) continue;
            // Falabella ya respondió que este no aplica a la categoría de este producto.
            const exigido = aprendidos.has(claveDeAtributo(attribute.feedName)) || aprendidos.has(claveDeAtributo(attribute.name));
            if (!exigido && (noAplican.has(claveDeAtributo(attribute.feedName)) || noAplican.has(claveDeAtributo(attribute.name)))) continue;

            const bruto = this.buscarAtributo(attributes, attribute.name);
            // Un texto que nombra a otro canal («…políticas de Mercado Libre») no es un dato del producto: no se envía a Falabella.
            const hayValor = bruto !== undefined && bruto !== null && String(bruto).trim() !== '' && !mencionaOtroCanal(bruto, 'falabella');
            // En una lista cerrada solo vale una de sus opciones (con la escritura de Falabella).
            // Si la persona confirmó a qué opción de Falabella corresponde este valor (un color que su lista no tiene), ese ajuste manda.
            let valor = hayValor
                ? (attribute.options?.length && !esCampoNumerico(attribute.inputType)
                    ? valorConAjuste({ canal: 'falabella', atributos: attributes, atributo: attribute.label || attribute.name, valor: String(bruto), opciones: attribute.options, automatico: (v, o) => opcionCercana(v.trim(), o) })
                    : this.valorPermitido(attribute, String(bruto)))
                : undefined;
            // Un color sin opción en este dato (p. ej. «Color básico») NO se rellena con lo que tenga guardado cada variante: cada talla saldría con
            // un valor distinto y Falabella partiría un mismo color en varias variantes. Queda como dato pendiente hasta que se resuelva una vez
            // para todo el color (ajuste por dato).
            // Los textos largos se acortan al máximo que acepta Falabella para ese campo (p. ej. «Contenido del paquete»: 172).
            const maximo = valor !== undefined ? limiteDeLongitud(attribute, attributes) : undefined;
            if (valor !== undefined && maximo && valor.length > maximo) valor = recortarTexto(valor, maximo);

            // Obligatorio por la categoría o porque Falabella ya rechazó este producto por dejarlo vacío.
            const obligatorio = attribute.isMandatory || aprendidos.has(claveDeAtributo(attribute.feedName)) || aprendidos.has(claveDeAtributo(attribute.name));
            // Una lista desplegable cuyas opciones Falabella no entrega (llega vacía) no se puede comprobar: lo que invente la IA
            // haría rechazar la ficha entera («does not appear to be a valid option»). Si es opcional, mejor no enviarla.
            if (!obligatorio && valor !== undefined && String(attribute.inputType ?? '').toLowerCase() === 'dropdown' && !attribute.options?.length) valor = undefined;
            if (obligatorio && valor === undefined) {
                faltantes.push(hayValor ? `${attribute.label || attribute.feedName} (valor no válido)` : (attribute.label || attribute.feedName));
                continue;
            }
            // Los opcionales con valor se envían: son los que suben la calidad del contenido.
            // FeedName ya viene con el nombre exacto de la etiqueta XML.
            if (valor !== undefined) propios[attribute.feedName] = valor;
        }

        if (faltantes.length) {
            return { reason: `le faltan datos que pide su categoria en Falabella: ${faltantes.join(', ')}` };
        }

        // ¿Se agrupa por talla y color (categoría sin campos «…Variant»)? Entonces todas las variantes comparten el nombre del grupo, como
        // los grupos de calzado que ya existen en las cuentas: lo que las distingue es su talla y su color, no el título.
        const grupoDelProducto = (product as any).group;
        const agrupaPorTallaYColor = !!grupoDelProducto && !noAplican.has('parentsku')
            && !categoriaAdmiteVariantes(categoryAttributes) && variacionPorTallaYColor(categoryAttributes);
        // Falabella guarda el NOMBRE por familia (el último envío gana) y muestra la variación (color, tamaño) aparte, por ficha. Si cada variante
        // llevara su etiqueta en el nombre («- 2 plazas», «- King»), una pisaría a la otra y alguna quedaría con el tamaño equivocado. Por eso
        // todas las variantes que salen bajo el mismo código padre llevan el MISMO nombre, sin color ni tamaño.
        const conCodigoPadre = !!grupoDelProducto && !noAplican.has('parentsku')
            && (categoriaAdmiteVariantes(categoryAttributes) || variacionPorTallaYColor(categoryAttributes));
        // Si la categoría no admite uno de los ejes (el tamaño de cama) como variación, cada valor de ese eje es una familia propia: su propio
        // código padre y su propio nombre con el tamaño. Así cada ficha lleva el tamaño correcto y los colores van dentro de cada familia.
        const ejesSeparados = conCodigoPadre ? ejesQueSeparanFamilias(grupoDelProducto.axes ?? [], categoryAttributes) : [];
        const etiquetaDeFamilia = ejesSeparados.map((e) => (product.variantValues as any)?.[e]).filter(Boolean).join(' · ');
        const valoresDelGrupoFa = (grupoDelProducto?.axes ?? []).flatMap((e: any) => e.values);
        const nombreComun = (agrupaPorTallaYColor || conCodigoPadre)
            ? (etiquetaDeFamilia
                ? tituloDeVariante(grupoDelProducto.name || product.aiTitle || product.name, etiquetaDeFamilia, valoresDelGrupoFa, 100)
                : nombreDeFamilia(grupoDelProducto.name || product.aiTitle || product.name, valoresDelGrupoFa, 100))
            : undefined;
        const codigoPadre = ((product as any).group?.parentSku ?? product.sku) + (etiquetaDeFamilia ? '-' + sufijoDeFamilia(etiquetaDeFamilia) : '');

        return {
            input: {
                sellerSku: product.sku,
                // Una variante sin ParentSku (categoría sin variantes) sale como ficha suelta: el color va en el nombre, y se arma desde el
                // nombre del grupo con hasta 100 caracteres, sin depender de un título guardado que pudo quedar cortado.
                name: this.nombreParaFalabella(
                    nombreComun
                    || (product.group && product.variantValues
                        ? tituloDeVariante(product.group.name, etiquetaDe(product.variantValues, product.group.axes ?? []), (product.group.axes ?? []).flatMap((e) => e.values), 100)
                        : undefined) || product.aiTitle || product.name,
                ),
                description,
                brand: attributes.brand || 'GENERICO',
                primaryCategory: category,
                price: precios.price,
                images: (product.images ?? []).map(i => i.url).filter(Boolean),
                salePrice: precios.promo?.salePrice ?? null,
                saleStart: precios.promo?.start ?? null,
                saleEnd: precios.promo?.end ?? null,
                stock: product.stock,
                status,
                packageWidth: Number(width),
                packageLength: Number(length),
                packageHeight: Number(height),
                packageWeight: Number(weight),
                productId: attributes.ean || attributes.gtin || undefined,
                // Muchas categorias exigen Variation aunque el producto no
                // tenga variantes; el SKU sirve como valor unico.
                variation: attributes.variation || product.sku,
                // Las categorías con campos «…Variant» obligatorios agrupan sus fichas por ParentSku: Falabella rechazaba esos campos
                // como vacíos aunque iban con valor. Una ficha suelta es su propio grupo (ParentSku = su SKU), salvo que Falabella ya
                // haya dicho que ParentSku no aplica a su categoría.
                // Una variante de un producto con variantes lleva el código de su grupo (así Falabella las junta); una ficha suelta, su propio SKU.
                // Solo si la categoría admite variantes (trae campos «…Variant»): si no, cada variante se publica como producto suelto.
                // Calzado y ropa no traen campos «…Variant» pero varían por talla y color: Falabella agrupa ahí por ParentSku (los grupos de
                // calzado que ya existen en las cuentas lo demuestran) y solo así lee Color y Talla; una ficha suelta de esas categorías
                // también lo necesita («Field 'Color' cannot be empty» con el color puesto). Si Falabella responde que ParentSku no
                // aplica, `noAplican` lo apaga solo.
                parentSku: noAplican.has('parentsku')
                    || !(categoriaAdmiteVariantes(categoryAttributes) || variacionPorTallaYColor(categoryAttributes)) ? undefined
                    : codigoPadre,
                extraAttributes: propios,
            },
        };
    }

    /** Falabella pide títulos de 20 a 100 caracteres: se corta en una palabra entera. */
    nombreParaFalabella(nombre: string): string {
        const limpio = String(nombre ?? '').replace(/\s+/g, ' ').trim();
        if (limpio.length <= 100) return limpio;
        const corte = limpio.slice(0, 100);
        const espacio = corte.lastIndexOf(' ');
        return (espacio > 60 ? corte.slice(0, espacio) : corte).replace(/[\s,\-–:;]+$/, '');
    }

    /** El valor ya normalizado si el atributo lo admite; undefined si es una lista cerrada que no lo incluye. */
    private valorPermitido(attribute: FalabellaAttribute, valor: string): string | undefined {
        const limpio = valor.trim();
        // Un campo numérico solo admite el número («3000 hilos» → «3000»): Falabella rechaza la ficha entera con «is not a valid integer value».
        if (esCampoNumerico(attribute.inputType)) return soloElNumero(limpio);
        if (!attribute.options?.length) return limpio || undefined;
        // La opción exacta o la más cercana («madera de pino» → «Madera»).
        return opcionCercana(limpio, attribute.options);
    }

    /**
     * Busca el valor de un atributo tolerando como este escrito: Falabella
     * los nombra `tipo_automotriz` y quien carga el producto puede haberlo
     * guardado como `tipoAutomotriz` o `TipoAutomotriz`.
     */
    buscarAtributo(attributes: Record<string, any>, feedName: string): any {
        const normalizar = (texto: string) => texto.toLowerCase().replace(/[^a-z0-9]/g, '');
        const buscado = normalizar(feedName);
        for (const [clave, valor] of Object.entries(attributes || {})) {
            if (normalizar(clave) === buscado) return valor;
        }
        return undefined;
    }

    /**
     * Publica varios productos en Falabella en el menor número de llamadas
     * posible.
     *
     * Falabella admite 50 llamadas seguidas a las acciones de feed y después
     * exige 2 minutos entre cada una, así que mandar un producto por llamada
     * deja de ser viable en cuanto hay catálogo. Aquí se agrupan de a 500,
     * que es lo que ellos recomiendan.
     *
     * Con `status: 'inactive'` el producto se crea en Falabella pero no queda
     * a la venta: útil para revisarlo antes de exponerlo, o para probar la
     * integración sin poner nada en el escaparate.
     */
    async publishBatchToFalabella(
        scope: SyncScope,
        connectionId: string | undefined,
        productIds: string[],
        options: { status?: 'active' | 'inactive' } = {},
    ) {
        if (!productIds?.length) {
            throw new BadRequestException('Selecciona al menos un producto para publicar.');
        }

        const userId = scope.userId;
        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        const credentials = this.credentialsOf(connection);

        const products = await this.productRepository.find({
            where: productIds.flatMap(id => [
                { id, store: { id: scope.storeId } },
                { id, store: IsNull(), owner: { id: userId } },
            ]) as any,
            relations: { store: true, group: true },
        });
        if (!products.length) {
            throw new NotFoundException('No se encontraron productos que publicar.');
        }
        // Los productos de antes de las tiendas pasan a la tienda desde la que se publican.
        for (const p of products) {
            if (!p.store) {
                await this.productRepository.update(p.id, { store: { id: scope.storeId } } as any);
                p.store = { id: scope.storeId } as any;
            }
        }

        const aceptados: { product: Product; input: FalabellaProductInput }[] = [];
        const rechazados: { sku: string; nombre: string; motivo: string }[] = [];
        let vinculados = 0;

        // Lo que ya está publicado en esta cuenta no se envía otra vez: Falabella lo rechazaría («el SKU ya existe»).
        const yaPublicados = new Set(
            (await this.listingLinkRepository.find({
                where: {
                    marketplace: 'falabella',
                    syncStatus: 'published',
                    connection: { id: connection.id },
                    product: { id: In(products.map(p => p.id)) },
                },
                relations: { product: true },
            })).map(l => l.product.id),
        );
        for (const p of products.filter(p => yaPublicados.has(p.id))) {
            rechazados.push({ sku: p.sku, nombre: p.name, motivo: 'ya está publicado en esta cuenta de Falabella' });
        }
        products.splice(0, products.length, ...products.filter(p => !yaPublicados.has(p.id)));
        if (!products.length) {
            return { message: 'Ese producto ya está publicado en Falabella.', enviados: 0, rechazados, lotes: [] };
        }

        // Si el SKU ya existe en Falabella (subido a mano o en un intento anterior) se vincula en vez de reenviarlo.
        const existentes = await this.falabellaApi
            .getProductsBySku(credentials, products.map(p => p.sku))
            .catch(() => [] as { SellerSku?: string }[]);
        const skusEnFalabella = new Set(existentes.map(f => String(f?.SellerSku ?? '').trim().toLowerCase()));
        const paraFotos: Product[] = [];
        for (const p of products.filter(p => skusEnFalabella.has(p.sku.trim().toLowerCase()))) {
            await this.vincularComoPublicado(connection.id, p);
            paraFotos.push(p);
            vinculados++;
            rechazados.push({ sku: p.sku, nombre: p.name, motivo: 'ya existía en Falabella: se vinculó con tu producto (no hace falta publicarlo otra vez)' });
        }
        if (paraFotos.length) await this.enviarImagenesAFalabella(connection.id, credentials, userId, paraFotos);
        products.splice(0, products.length, ...products.filter(p => !skusEnFalabella.has(p.sku.trim().toLowerCase())));
        if (!products.length) {
            return {
                message: vinculados ? 'Ese producto ya estaba en Falabella: quedó vinculado.' : 'Nada que publicar.',
                enviados: 0,
                rechazados,
                lotes: [],
            };
        }

        // Se consultan los atributos de cada categoria una sola vez, por mas
        // productos que la compartan.
        const atributosPorCategoria = new Map<string, FalabellaAttribute[]>();
        for (const product of products) {
            const categoria = this.categoriaFalabella(product);
            if (!categoria || atributosPorCategoria.has(String(categoria))) continue;
            try {
                atributosPorCategoria.set(
                    String(categoria),
                    await this.falabellaApi.getCategoryAttributes(credentials, categoria),
                );
            } catch (error: any) {
                // Si no se pueden consultar, seguimos con las validaciones
                // basicas: es peor bloquear la publicacion entera.
                console.warn(`[Sync] No se pudieron leer los atributos de la categoria ${categoria}: ${error?.message}`);
            }
        }

        // Falabella rechaza el producto entero si la marca no está en su catálogo: se comprueba antes.
        const marcas = await this.falabellaApi.brandsIndex(credentials).catch(() => null);
        const normalizar = (t: string) => t.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

        const bloqueadas = await this.bloqueadas?.idsDe(scope.storeId) ?? new Set<string>();
        for (const product of products) {
            const categoria = this.categoriaFalabella(product);
            // Una categoría que la tienda no puede usar no se envía: Falabella la rechazaría.
            if (categoria && bloqueadas.has(String(categoria))) {
                rechazados.push({ sku: product.sku, nombre: product.name, motivo: 'su categoría de Falabella necesita cambiarse: publícalo desde el producto o elige otra en «Preparar para Falabella»' });
                continue;
            }
            let paraValidar = product;
            const marca = String((product.aiAttributes as any)?.brand ?? '').trim();
            if (marcas && marca && normalizar(marca) !== 'generico') {
                const canonica = marcas.get(normalizar(marca));
                if (!canonica) {
                    rechazados.push({
                        sku: product.sku,
                        nombre: product.name,
                        motivo: `la marca «${marca}» no existe en el catálogo de Falabella: elige una de la lista o usa GENERICO`,
                    });
                    continue;
                }
                paraValidar = { ...product, aiAttributes: { ...((product.aiAttributes as any) || {}), brand: canonica } } as Product;
            }
            const resultado = this.toFalabellaInput(
                paraValidar,
                options.status ?? 'active',
                atributosPorCategoria.get(String(categoria)) ?? [],
            );
            if ('reason' in resultado) {
                rechazados.push({ sku: product.sku, nombre: product.name, motivo: resultado.reason });
            } else {
                aceptados.push({ product, input: resultado.input });
            }
        }

        if (!aceptados.length) {
            return {
                message: 'Ningún producto cumple los requisitos de Falabella.',
                enviados: 0,
                rechazados,
                lotes: [],
            };
        }

        const lotes: { feedId: string; productos: number }[] = [];

        // Una familia de variantes (mismo ParentSku) va entera en un mismo envío.
        for (const lote of chunkPorFamilia(aceptados, (x) => String(x.input.parentSku ?? x.product.sku).trim().toLowerCase(), 500)) {
            const feedId = await this.falabellaApi.productCreate(
                credentials,
                lote.map(x => x.input),
                this.falabellaOperatorCode,
            );

            const feed = await this.feedRepository.save(this.feedRepository.create({
                marketplace: 'falabella',
                externalFeedId: feedId,
                action: 'ProductCreate',
                skus: lote.map(x => x.product.sku),
                status: 'pending',
                totalRecords: lote.length,
                owner: { id: userId } as any,
                connection: { id: connection.id } as any,
            }));

            // El enlace queda pendiente: Falabella confirma después si entró.
            for (const { product } of lote) {
                let link = await this.listingLinkRepository.findOne({
                    where: { product: { id: product.id }, connection: { id: connection.id } },
                });
                if (!link) {
                    link = this.listingLinkRepository.create({
                        marketplace: 'falabella',
                        externalId: product.sku,
                        product,
                        connection: { id: connection.id } as any,
                    });
                }
                link.syncStatus = 'pending';
                link.lastError = null as any;
                await this.listingLinkRepository.save(link);
            }

            // El estado se consulta en diferido: el procesado no es inmediato.
            await this.syncQueue.add(
                'falabella-feed',
                { feedRecordId: feed.id, userId },
                { delay: 30_000 },
            );

            lotes.push({ feedId, productos: lote.length });
        }

        return {
            message:
                `Enviados ${aceptados.length} productos a Falabella en ${lotes.length} ` +
                `${lotes.length === 1 ? 'lote' : 'lotes'}. Falabella los procesa en segundo plano; ` +
                `el estado se actualiza solo en unos minutos.`,
            enviados: aceptados.length,
            rechazados,
            lotes,
        };
    }

    /**
     * Envía las fotos de los productos a Falabella. El alta no las lleva: sin ellas la ficha queda
     * rechazada en el control de calidad. Nunca interrumpe lo que se esté haciendo.
     */
    private async enviarImagenesAFalabella(connectionId: string, credentials: FalabellaCredentials, userId: string, products: Product[]): Promise<void> {
        try {
            const items = products
                .map(p => ({
                    sellerSku: p.sku,
                    urls: (p.images ?? []).map(i => i.url).filter(Boolean),
                }))
                .filter(i => i.urls.length);
            if (!items.length) return;
            const feedId = await this.falabellaApi.setImages(credentials, items);
            const feed = await this.feedRepository.save(this.feedRepository.create({
                marketplace: 'falabella',
                externalFeedId: feedId,
                action: 'Image',
                skus: items.map(i => i.sellerSku),
                status: 'pending',
                totalRecords: items.length,
                owner: { id: userId } as any,
                connection: { id: connectionId } as any,
            }));
            await this.syncQueue.add('falabella-feed', { feedRecordId: feed.id, userId }, { delay: 60_000 });
        } catch (error: any) {
            console.warn(`[Sync] No se pudieron enviar las fotos a Falabella: ${error?.message}`);
        }
    }

    /**
     * Vuelve a mandar a Falabella las fotos de fichas que ya existen allí (p. ej. rechazadas por «Images Missing»), sin tocar su estado
     * en Synkro. Solo envía los productos de la tienda con enlace a esa cuenta y con fotos; el resto se devuelve con su motivo.
     */
    /** Última petición de reenvío de fotos por cuenta de Falabella: entre dos peticiones hay una pausa por los límites de llamadas de Falabella. */
    private readonly ultimoReenvioDeFotos = new Map<string, number>();

    async reenviarFotosAFalabella(scope: SyncScope, connectionId: string | undefined, productIds: string[]) {
        if (!productIds?.length) throw new BadRequestException('Selecciona al menos un producto.');
        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        const credentials = this.credentialsOf(connection);
        // Control: Falabella limita las llamadas de toda la cuenta; reenviar a cada momento no acelera nada y puede frenar el stock y el precio.
        const espera = segundosParaOtraPeticion(this.ultimoReenvioDeFotos.get(connection.id));
        if (espera > 0) throw new HttpException(`Ya se mandaron fotos a Falabella hace poco. Espera ${espera} segundos antes de volver a enviar: Falabella limita las llamadas de la cuenta.`, HttpStatus.TOO_MANY_REQUESTS);
        const excedentes = productIds.slice(MAX_PRODUCTOS_POR_PETICION);
        productIds = productIds.slice(0, MAX_PRODUCTOS_POR_PETICION);
        const productos = await this.productRepository.find({ where: { id: In(productIds), store: { id: scope.storeId } } as any });
        const enlacesDeFalabella = await this.listingLinkRepository.find({
            where: { marketplace: 'falabella', connection: { id: connection.id }, product: { id: In(productos.map(p => p.id)) } },
            relations: { product: true },
        });
        const enlaces = new Set(enlacesDeFalabella.map(l => l.product.id));
        // Solo a quien Falabella rechazó por sus imágenes: lo demás ya las tiene o las está procesando, y reenviarlas solo gasta llamadas.
        const faltaImagen = new Set(enlacesDeFalabella.filter(l => l.syncStatus === 'error' && /image/i.test(l.lastError ?? '')).map(l => l.product.id));
        const omitidos: { sku: string; motivo: string }[] = [];
        const paraEnviar: Product[] = [];
        for (const p of productos) {
            if (!enlaces.has(p.id)) omitidos.push({ sku: p.sku, motivo: 'no está enlazado a esta cuenta de Falabella' });
            else if (!faltaImagen.has(p.id)) omitidos.push({ sku: p.sku, motivo: 'a Falabella no le falta la imagen de este producto (ya las tiene o las está procesando)' });
            else if (!(p.images ?? []).some(i => i?.url)) omitidos.push({ sku: p.sku, motivo: 'no tiene fotos en Synkro' });
            else {
                // Espera entre reenvíos del mismo producto y tope de intentos: si con varios no entran, el problema no es de tiempo.
                const decision = decidirReenvio((p.aiAttributes as any)?._fotosReenvio);
                if (decision.permitido) paraEnviar.push(p);
                else omitidos.push({ sku: p.sku, motivo: decision.motivo });
            }
        }
        if (excedentes.length) omitidos.push({ sku: `(+${excedentes.length} más)`, motivo: `se aceptan hasta ${MAX_PRODUCTOS_POR_PETICION} productos por envío: vuelve a pedirlo en unos minutos para el resto` });
        // Un envío por cada 100 productos: así un lote grande no se rechaza entero por tamaño.
        for (let i = 0; i < paraEnviar.length; i += 100) {
            await this.enviarImagenesAFalabella(connection.id, credentials, scope.userId, paraEnviar.slice(i, i + 100));
        }
        if (paraEnviar.length) {
            this.ultimoReenvioDeFotos.set(connection.id, Date.now());
            // Se anota cuándo y cuántas veces, para no repetirlo a cada momento.
            for (const p of paraEnviar) {
                const atributos: Record<string, any> = { ...((p.aiAttributes as any) || {}) };
                atributos._fotosReenvio = anotarReenvio(atributos._fotosReenvio);
                await this.productRepository.update(p.id, { aiAttributes: atributos } as any);
            }
        }
        return { enviados: paraEnviar.length, omitidos };
    }

    /** El producto ya existe en Falabella (se subió a mano o en un envío anterior): se vincula como publicado. */
    private async vincularComoPublicado(connectionId: string, product: Product): Promise<void> {
        let link = await this.listingLinkRepository.findOne({
            where: { product: { id: product.id }, connection: { id: connectionId } },
        });
        if (!link) {
            link = this.listingLinkRepository.create({
                marketplace: 'falabella',
                externalId: product.sku,
                product,
                connection: { id: connectionId } as any,
            });
        }
        link.syncStatus = 'published';
        link.lastError = null as any;
        link.lastStockSynced = product.stock;
        link.lastPriceSynced = product.price as any;
        link.lastSyncedAt = new Date();
        await this.listingLinkRepository.save(link);
    }

    /**
     * Consulta el estado de un lote y aplica el resultado a cada producto.
     * Si Falabella sigue procesando, se vuelve a preguntar más tarde.
     */
    /**
     * Cada cuánto se vuelve a preguntar por un envío que Falabella todavía procesa: al principio cada minuto,
     * luego cada 3 y al final cada 10. Después de ~3 horas se da por perdido (ver FEED_MAX_INTENTOS).
     */
    private retrasoDeFeed(intento: number): number {
        if (intento < 5) return 60_000;
        if (intento < 15) return 180_000;
        return 600_000;
    }

    /**
     * Si la consulta del estado de un envío falla (red, límite de Falabella, un error propio), se vuelve a
     * intentar más tarde en vez de dejar el producto en «Publicando…» para siempre. Tras el máximo de intentos se rinde.
     */
    async reintentarRevisionDeFeed(feedRecordId: string, userId: string, intento: number, motivo: string): Promise<{ status: string }> {
        console.warn(`[Sync] Revisión del feed ${feedRecordId} falló (intento ${intento}): ${motivo}`);
        if (intento >= FEED_MAX_INTENTOS) {
            const feed = await this.feedRepository.findOne({ where: { id: feedRecordId } });
            if (feed) {
                feed.status = 'timeout';
                await this.feedRepository.save(feed);
            }
            await this.notifications.notify(userId, {
                type: 'publish-error',
                severity: 'error',
                title: 'No se pudo comprobar un envío a Falabella',
                body: `Revisa el Seller Center. Último error: ${motivo}`,
                marketplace: 'falabella',
            });
            return { status: 'timeout' };
        }
        await this.syncQueue.add('falabella-feed', { feedRecordId, userId, intento: intento + 1 }, { delay: this.retrasoDeFeed(intento) });
        return { status: 'reintento' };
    }

    async checkFalabellaFeed(feedRecordId: string, userId: string, intento = 0): Promise<{ status: string }> {
        const feed = await this.feedRepository.findOne({
            where: { id: feedRecordId },
            relations: { connection: true },
        });
        if (!feed) return { status: 'desconocido' };

        // Un lote anterior a las cuentas por tienda usa la primera cuenta del usuario.
        const feedConnectionId = feed.connection?.id
            ?? (await this.getValidConnection(userId, 'falabella')).id;
        const credentials = await this.getFalabellaCredentials(feedConnectionId);
        const estado = await this.falabellaApi.getFeedStatus(credentials, feed.externalFeedId);

        feed.status = estado.status;
        feed.totalRecords = estado.totalRecords || feed.totalRecords;
        feed.processedRecords = estado.processedRecords;
        feed.failedRecords = estado.failedRecords;
        feed.errors = estado.errors.length ? estado.errors : null;
        await this.feedRepository.save(feed);

        const terminado = /finished|canceled|error/i.test(estado.status);
        if (!terminado) {
            // Falabella no termina nunca: se deja de preguntar y se avisa, en vez de consultar sin fin.
            if (intento >= FEED_MAX_INTENTOS) {
                feed.status = 'timeout';
                await this.feedRepository.save(feed);
                if (feed.action === 'ProductCreate') {
                    for (const sku of feed.skus || []) {
                        const link = await this.listingLinkRepository.findOne({ where: { connection: { id: feedConnectionId }, product: { sku }, syncStatus: 'pending' } });
                        if (!link) continue;
                        link.syncStatus = 'error';
                        link.lastError = 'Falabella no terminó de procesar el envío en varias horas. Revisa el Seller Center y vuelve a pulsar Publicar.';
                        await this.listingLinkRepository.save(link);
                    }
                    await this.notifications.notify(userId, {
                        type: 'publish-error',
                        severity: 'error',
                        title: 'Falabella no respondió al envío',
                        body: 'Lleva varias horas sin terminar de procesar el lote. Revisa el Seller Center y vuelve a publicar si hace falta.',
                        marketplace: 'falabella',
                        meta: { feedId: feed.externalFeedId },
                    });
                }
                // Un cambio de precio, contenido, stock o fotos que Falabella nunca terminó también se avisa: antes solo se avisaba de las altas y
                // la persona creía que el cambio estaba hecho.
                else {
                    const que = feed.action === 'ProductUpdate' ? 'un cambio de precio' : feed.action === 'ContentUpdate' ? 'una actualización de contenido'
                        : feed.action === 'UpdateStock' ? 'un cambio de stock' : feed.action === 'Image' ? 'el envío de fotos' : 'un envío';
                    await this.notifications.notify(userId, {
                        type: 'publish-error',
                        severity: 'warning',
                        title: `Falabella no terminó de procesar ${que}`,
                        body: `Lleva varias horas en cola (${(feed.skus ?? []).slice(0, 5).join(', ')}${(feed.skus ?? []).length > 5 ? '…' : ''}). Revisa el Seller Center y vuelve a enviarlo si hace falta.`,
                        marketplace: 'falabella',
                        meta: { feedId: feed.externalFeedId },
                    });
                }
                return { status: 'timeout' };
            }
            // Sigue en cola dentro de Falabella: se vuelve a mirar, cada vez con más calma.
            console.log(`[Sync] Feed Falabella ${feed.externalFeedId} (${feed.action}) sigue «${estado.status}»: ${estado.processedRecords}/${estado.totalRecords} procesados, intento ${intento}.`);
            await this.syncQueue.add('falabella-feed', { feedRecordId, userId, intento: intento + 1 }, { delay: this.retrasoDeFeed(intento) });
            return { status: estado.status };
        }

        // El aviso de Falabella y la consulta periódica pueden llegar casi a la vez: solo el primero procesa el resultado
        // (si no, las fotos se mandarían dos veces).
        const primero = await this.redis.set(`feed-procesado:${feed.id}`, '1', 'EX', 86_400, 'NX');
        if (!primero) return { status: estado.status };

        const erroresPorSku = new Map<string, string>();
        for (const error of estado.errors) {
            // Una ficha puede traer varios errores: se juntan todos (antes cada uno pisaba al anterior y solo se veía el último).
            if (error.sku) erroresPorSku.set(error.sku, [erroresPorSku.get(error.sku), error.message].filter(Boolean).join('; '));
        }

        // Las fotos no cambian el estado de ningún producto: solo se avisa si Falabella las rechazó.
        if (feed.action === 'Image' || feed.action === 'ContentUpdate') {
            if (estado.failedRecords > 0) {
                const detalle = estado.errors.slice(0, 3).map(e => `${e.sku ? e.sku + ': ' : ''}${e.message}`).join(' — ');
                await this.notifications.notify(userId, {
                    type: 'publish-error',
                    severity: 'error',
                    title: (feed.action === 'Image' ? 'Falabella rechazó las fotos de ' : 'Falabella rechazó la actualización de ') + estado.failedRecords + (estado.failedRecords === 1 ? ' producto' : ' productos'),
                    body: detalle || 'Revisa el detalle del lote en Marketplaces.',
                    marketplace: 'falabella',
                    meta: { feedId: feed.externalFeedId },
                });
            }
            return { status: estado.status };
        }

        // Los feeds de precio o stock no publican nada: se tratan aparte.
        if (feed.action !== 'ProductCreate') {
            return this.aplicarResultadoActualizacion(feed, userId, feedConnectionId, erroresPorSku, estado);
        }

        const recienCreados: Product[] = [];
        const avisosDeCategoria = new Map<string, string>();
        for (const sku of feed.skus || []) {
            const link = await this.listingLinkRepository.findOne({
                where: { connection: { id: feedConnectionId }, product: { sku } },
                relations: { product: true },
            });
            if (!link) continue;

            let error = erroresPorSku.get(sku) ? decodificarEntidades(erroresPorSku.get(sku)) : erroresPorSku.get(sku);
            // «SKU already used by another product»: ya está en Falabella, no es un fallo. Se comprueba y se vincula.
            if (error && /already used|already exists|ya existe|ya está en uso/i.test(error)) {
                const fichas = await this.falabellaApi.getProductsBySku(credentials, [sku]).catch(() => []);
                if (fichas.length) error = undefined;
            }
            // «X, Y is/are not applicable to <categoría>»: se anotan para no volver a enviarlos y que el siguiente intento pase.
            const noAplican = leerAtributosNoAplicables(error);
            // «'texto' is more than N characters long»: se anota el máximo de ese campo para acortarlo en el siguiente envío.
            const largos = link.product ? leerLimitesDeLongitud(error) : [];
            if (largos.length && link.product) {
                const actuales = { ...((link.product.aiAttributes as any) || {}) };
                const maxLen: Record<string, number> = { ...(actuales._maxLen ?? {}) };
                for (const { valor, max } of largos) {
                    const clave = Object.keys(actuales).find(k => !k.startsWith('_') && typeof actuales[k] === 'string' && actuales[k].trim() !== '' && (actuales[k].trim() === valor.trim() || valor.startsWith(actuales[k].trim().slice(0, 40))));
                    if (clave) maxLen[claveDeAtributo(clave)] = max;
                }
                await this.productRepository.update(link.product.id, { aiAttributes: { ...actuales, _maxLen: maxLen } } as any);
                link.product.aiAttributes = { ...actuales, _maxLen: maxLen } as any;
            }
            if (noAplican.length && link.product) {
                const previos: string[] = (link.product.aiAttributes as any)?._noAplica ?? [];
                await this.productRepository.update(link.product.id, {
                    aiAttributes: { ...((link.product.aiAttributes as any) || {}), _noAplica: [...new Set([...previos, ...noAplican])] },
                } as any);
            }
            // «Field 'X' cannot be empty»: la categoría no lo marca obligatorio pero Falabella lo exige; el siguiente intento lo pide antes de enviar.
            // Solo cuenta lo que de verdad está vacío en el producto: si tiene valor, Falabella lo rechazó por otro motivo (p. ej. otro error de la misma ficha).
            const vacios = link.product
                ? leerAtributosVacios(error).filter(a => String(this.buscarAtributo((link.product!.aiAttributes as any) || {}, a) ?? '').trim() === '')
                : [];
            if (vacios.length && link.product) {
                const actuales = { ...((link.product.aiAttributes as any) || {}) };
                const previos: string[] = actuales._obligatorios ?? [];
                // Si Falabella lo exige, deja de estar en «no aplica»: ese choque lo dejaba sin enviar aunque estuviera lleno.
                const exigidos = new Set(vacios.map(claveDeAtributo));
                const noAplica: string[] = (actuales._noAplica ?? []).filter((k: string) => !exigidos.has(claveDeAtributo(k)));
                const nuevos = { ...actuales, _obligatorios: [...new Set([...previos, ...vacios])], ...(actuales._noAplica ? { _noAplica: noAplica } : {}) };
                await this.productRepository.update(link.product.id, { aiAttributes: nuevos } as any);
                link.product.aiAttributes = nuevos as any;
            }
            const avisoDeCategoria = error && link.product && esCategoriaNoHabilitada(error) ? await this.bloquearCategoriaDeTienda(link.product, error) : null;
            if (avisoDeCategoria) avisosDeCategoria.set(sku, avisoDeCategoria);
            const noHabilitada = !!avisoDeCategoria;
            const categoriaMala = !noHabilitada && !!error && !!link.product && esCategoriaEquivocada(error);
            if (categoriaMala) await this.descartarCategoria(link.product);
            if (error) {
                link.syncStatus = 'error';
                link.lastError = avisoDeCategoria ? avisoDeCategoria : noAplican.length
                    ? `${error} — se quitaron esos datos: vuelve a publicar.`
                    : vacios.length ? `${error} — ahora se pide como obligatorio: complétalo en «Revisar y editar los datos» (elige una opción de la lista) y vuelve a publicar.`
                    : categoriaMala ? `${error} — Synkro descartó esa categoría: al pulsar Publicar de nuevo elegirá otra.` : error;
            } else {
                link.syncStatus = 'published';
                link.lastError = null as any;
                link.lastStockSynced = link.product?.stock ?? link.lastStockSynced;
                link.lastPriceSynced = link.product?.price ?? link.lastPriceSynced;
                link.lastSyncedAt = new Date();
                if (link.product) recienCreados.push(link.product);
            }
            await this.listingLinkRepository.save(link);
        }

        // Con la ficha creada se mandan sus fotos: es el paso que falta para pasar el control de calidad.
        // Con las fotos dentro del alta no hace falta un segundo envío (gasta una de las 50 llamadas de Falabella):
        // solo sale como respaldo si Falabella rechaza la ficha por falta de fotos (ver refreshFalabellaQc).
        if (recienCreados.length && !this.fotosEnElAlta) await this.enviarImagenesAFalabella(feedConnectionId, credentials, userId, recienCreados);

        console.log(
            `[Sync] Feed Falabella ${feed.externalFeedId}: ${estado.status}, ` +
            `${estado.processedRecords} ok, ${estado.failedRecords} con error.`,
        );

        const correctos = Math.max(0, estado.processedRecords - estado.failedRecords);
        if (correctos > 0) {
            await this.notifications.notify(userId, {
                type: 'publish',
                severity: 'success',
                title: `Falabella publicó ${correctos} ${correctos === 1 ? 'producto' : 'productos'}`,
                body: `El lote terminó correctamente. Falabella los revisará antes de ponerlos a la venta.`,
                marketplace: 'falabella',
                meta: { feedId: feed.externalFeedId },
            });
        }
        if (estado.failedRecords > 0) {
            // Se listan los primeros motivos: con el detalle a la vista se
            // puede corregir sin entrar a buscarlo a otra pantalla.
            // La restricción de categoría de la tienda no se le muestra a la persona: solo qué hacer.
            const errores = estado.errors.map(e => (esCategoriaNoHabilitada(e.message) ? { ...e, message: avisosDeCategoria.get(e.sku ?? '') ?? AVISO_CATEGORIA_A_CAMBIAR } : e));
            const detalle = errores
                .slice(0, 3)
                .map(e => `${e.sku ? e.sku + ': ' : ''}${e.message}`)
                .join(' — ');
            await this.notifications.notify(userId, {
                type: 'publish-error',
                severity: 'error',
                title: `Falabella rechazó ${estado.failedRecords} ${estado.failedRecords === 1 ? 'producto' : 'productos'}`,
                body: detalle || 'Revisa el detalle del lote en Marketplaces.',
                marketplace: 'falabella',
                meta: { feedId: feed.externalFeedId, errors: errores.slice(0, 10) },
            });
        }

        return { status: estado.status };
    }

    // ─────────────────────────────────────────────────────────────
    // Inventory sync (push)
    // ─────────────────────────────────────────────────────────────

    /**
     * Updates local stock/price and enqueues a push to every marketplace
     * where the product is published.
     */
    async updateInventory(scope: SyncScope, productId: string, dto: UpdateInventoryDto, opciones: { siempreRevision?: boolean } = {}) {
        if (dto.stock === undefined && dto.price === undefined) {
            throw new BadRequestException('Envía al menos stock o price.');
        }

        const product = await this.findScopedProduct(scope, productId);

        // Solo las publicaciones de ESTA tienda: el producto puede estar en
        // cuentas de otra tienda del mismo dueño y esas no se tocan desde aquí.
        const links = await this.listingLinkRepository.find({
            where: {
                product: { id: productId },
                syncStatus: In(['published', 'paused']),
                connection: { store: { id: scope.storeId } },
            },
            relations: { connection: true },
        });

        // Modo revisión: el cambio espera aprobación y no toca ni el producto
        // ni los canales. Sin canales publicados no hay nada que revisar.
        // `siempreRevision` (lo que pide un asistente por el MCP) espera aprobación aunque la tienda tenga el modo revisión apagado.
        if (links.length && (opciones.siempreRevision || (await this.changeRequests.isReviewMode(scope.storeId)))) {
            const solicitudes = await this.changeRequests.createFromInventory(
                scope,
                product,
                dto,
                links.map(l => ({ marketplace: l.marketplace, connectionId: l.connection!.id })),
            );
            return {
                pending: solicitudes.length,
                message: solicitudes.length
                    ? `Cambio en revisión: ${solicitudes.length} solicitud(es) esperan aprobación antes de enviarse a ${[...new Set(links.map(l => nombreCanal(l.marketplace)))].join(', ')}.`
                    : 'No hay cambios respecto a los valores actuales.',
            };
        }

        if (dto.stock !== undefined) product.stock = dto.stock;
        if (dto.price !== undefined) product.price = dto.price;
        await this.productRepository.save(product);

        for (const link of links) {
            await this.syncQueue.add('inventory', {
                productId,
                userId: scope.userId,
                marketplace: link.marketplace,
                connectionId: link.connection!.id,
                // Ripley manda solo lo que se editó (el precio no sale si solo se cambió el stock).
                conPrecio: dto.price !== undefined,
                conStock: dto.stock !== undefined,
            });
        }

        return {
            message: links.length
                ? `Inventario actualizado. Sincronizando con: ${[...new Set(links.map(l => nombreCanal(l.marketplace)))].join(', ')}.`
                : 'Inventario actualizado localmente. El producto aún no está publicado en ningún marketplace.',
        };
    }

    /**
     * El precio del producto para TODAS las variantes de un grupo. Cada variante sigue las reglas de siempre: con el modo revisión
     * encendido cada una deja sus solicitudes (una por canal) esperando aprobación, que la pestaña Revisión agrupa bajo el grupo.
     */
    async updateGroupInventory(scope: SyncScope, groupId: string, dto: { price: number }) {
        const variantes = await this.productRepository.find({
            where: { group: { id: groupId }, store: { id: scope.storeId } },
            select: { id: true },
            order: { createdAt: 'ASC' },
        });
        if (!variantes.length) throw new NotFoundException('No se encontró ese grupo de variantes en esta tienda.');
        let pendientes = 0;
        for (const v of variantes) {
            const r: any = await this.updateInventory(scope, v.id, { price: dto.price });
            if (r && 'pending' in r) pendientes += Number(r.pending) || 0;
        }
        return {
            variantes: variantes.length,
            pending: pendientes,
            message: pendientes
                ? `Cambio en revisión: ${pendientes} solicitud(es) de ${variantes.length} variantes esperan aprobación. Apruébalas juntas en la pestaña Revisión.`
                : `Precio actualizado en las ${variantes.length} variantes.`,
        };
    }

    /**
     * El canal de una publicación tiene un stock distinto al de Synkro (alguien lo cambió allí, o un envío no llegó): vuelve a mandar
     * el de Synkro a ESA cuenta. Con el modo revisión encendido queda como solicitud pendiente, igual que cualquier cambio de stock.
     */
    async resendListingStock(scope: SyncScope, linkId: string): Promise<{ pending?: number; message: string }> {
        const link = await this.listingLinkRepository.findOne({
            where: { id: linkId, connection: { store: { id: scope.storeId } } },
            relations: { connection: true, product: true },
        });
        if (!link || !link.connection || !link.product) throw new NotFoundException('No se encontró esa publicación en esta tienda.');
        if (!['published', 'paused'].includes(link.syncStatus)) throw new BadRequestException('Esa publicación no está activa en el canal.');
        if (link.pausedByUser) throw new BadRequestException('La pausaste tú: reanúdala antes de reenviarle el stock.');
        const product = await this.findScopedProduct(scope, link.product.id);
        // Ripley está en piloto: solo recibe stock si el envío está encendido y el SKU está en la lista permitida.
        if (link.marketplace === 'ripley' && (process.env.RIPLEY_PUSH_ENABLED !== 'true' || !skuPermitidoParaRipley(product.sku))) {
            throw new BadRequestException('El envío de stock a Ripley sigue en piloto y todavía no está habilitado para este SKU.');
        }
        if (link.lastStockSynced === product.stock) throw new BadRequestException(`El canal ya tiene el mismo stock que Synkro (${product.stock}).`);

        const canal = nombreCanal(link.marketplace);
        if (await this.changeRequests.isReviewMode(scope.storeId)) {
            await this.changeRequests.createStockResend(scope, product, { marketplace: link.marketplace, connectionId: link.connection.id, channelStock: link.lastStockSynced ?? null });
            return { pending: 1, message: `Reenvío en revisión: apruébalo en la pestaña Revisión para mandar ${product.stock} u. a ${canal}.` };
        }
        await this.syncQueue.add('inventory', { productId: product.id, userId: scope.userId, marketplace: link.marketplace, connectionId: link.connection.id });
        return { message: `Enviando ${product.stock} u. a ${canal}.` };
    }

    /**
     * El precio de una publicación de Ripley es distinto al de Synkro: vuelve a mandar el precio normal de Synkro a ESA cuenta
     * (solo el precio: el stock de Ripley no se toca). Con el modo revisión encendido queda como solicitud pendiente.
     * Solo Ripley, y solo en ofertas sin rebaja: las rebajas de Ripley no las toca Synkro.
     */
    async resendListingPrice(scope: SyncScope, linkId: string): Promise<{ pending?: number; message: string }> {
        const link = await this.listingLinkRepository.findOne({
            where: { id: linkId, connection: { store: { id: scope.storeId } } },
            relations: { connection: true, product: true },
        });
        if (!link || !link.connection || !link.product) throw new NotFoundException('No se encontró esa publicación en esta tienda.');
        if (link.marketplace !== 'ripley') throw new BadRequestException('El reenvío de precio solo está disponible para Ripley.');
        if (!['published', 'paused'].includes(link.syncStatus)) throw new BadRequestException('Esa publicación no está activa en el canal.');
        if (link.pausedByUser) throw new BadRequestException('La pausaste tú: reanúdala antes de reenviarle el precio.');
        const product = await this.findScopedProduct(scope, link.product.id);
        if (process.env.RIPLEY_PUSH_ENABLED !== 'true' || !skuPermitidoParaRipley(product.sku)) {
            throw new BadRequestException('El envío a Ripley todavía no está habilitado para este SKU.');
        }
        if (process.env.RIPLEY_PUSH_PRICE !== 'true') throw new BadRequestException('El envío de precios a Ripley todavía no está habilitado.');
        if (link.priceOverride != null && Number(link.priceOverride) > 0) {
            throw new BadRequestException('Esa cuenta tiene un precio propio fijado: cámbialo desde la ficha del producto.');
        }
        if (link.salePrice != null) {
            throw new BadRequestException(`Esa oferta tiene una rebaja en Ripley (${link.salePrice}); Synkro no cambia el precio de las ofertas con rebaja.`);
        }
        const precio = Number(product.price);
        if (!(precio > 0)) throw new BadRequestException('El producto no tiene un precio válido.');
        const delCanal = link.regularPrice ?? link.lastPriceSynced;
        if (delCanal != null && Number(delCanal) === precio) throw new BadRequestException(`El canal ya tiene el mismo precio que Synkro (${precio}).`);

        if (await this.changeRequests.isReviewMode(scope.storeId)) {
            await this.changeRequests.createPriceResend(scope, product, { marketplace: link.marketplace, connectionId: link.connection.id, channelPrice: delCanal != null ? Number(delCanal) : null });
            return { pending: 1, message: `Reenvío en revisión: apruébalo en la pestaña Revisión para mandar el precio ${precio} a Ripley.` };
        }
        await this.syncQueue.add('inventory', { productId: product.id, userId: scope.userId, marketplace: link.marketplace, connectionId: link.connection.id, conPrecio: true, conStock: false });
        return { message: `Enviando el precio ${precio} a Ripley.` };
    }

    /**
     * El descuento de UNA cuenta (Falabella o Ripley). Cada canal guarda sus precios a su manera, así que el descuento es por cuenta:
     * lo que se pone aquí sustituye, solo para esa cuenta, al descuento general del producto.
     *  - Falabella: con el modo revisión espera aprobación (aprobarlo lo guarda en esa cuenta y lo manda); sin él se guarda y se manda
     *    al instante. Quitarlo de Falabella se hace en el Seller Center.
     *  - Ripley: espera aprobación en Revisión (o sale al instante con el modo revisión apagado). Solo cambia el descuento: el stock y
     *    el precio de lista no se tocan, y el descuento debe ser menor que la lista. Sin precio, lo quita.
     */
    async setListingPromo(
        scope: SyncScope,
        linkId: string,
        dto: { salePrice?: number | null; saleStart?: string | null; saleEnd?: string | null },
    ): Promise<{ pending?: number; message: string }> {
        const link = await this.listingLinkRepository.findOne({
            where: { id: linkId, connection: { store: { id: scope.storeId } } },
            relations: { connection: true, product: true },
        });
        if (!link || !link.connection || !link.product) throw new NotFoundException('No se encontró esa publicación en esta tienda.');
        if (!['ripley', 'falabella', 'mercadolibre', 'woocommerce'].includes(link.marketplace)) throw new BadRequestException('El descuento por canal solo está disponible para Falabella, Mercado Libre, WooCommerce y Ripley.');
        if (!['published', 'paused'].includes(link.syncStatus)) throw new BadRequestException('Esa publicación no está activa en el canal.');
        if (link.pausedByUser) throw new BadRequestException('La pausaste tú: reanúdala antes de cambiar su descuento.');
        const product = await this.findScopedProduct(scope, link.product.id);

        const quitar = dto.salePrice === null || dto.salePrice === undefined;
        const inicio = quitar ? null : fechaDeFalabella(dto.saleStart);
        const fin = quitar ? null : fechaDeFalabella(dto.saleEnd);
        if (!quitar && dto.saleStart && !inicio) throw new BadRequestException('La fecha de inicio no es válida (usa AAAA-MM-DD).');
        if (!quitar && dto.saleEnd && !fin) throw new BadRequestException('La fecha de fin no es válida (usa AAAA-MM-DD).');
        if (inicio && fin && fin < inicio) throw new BadRequestException('La fecha de fin no puede ser anterior a la de inicio.');
        const precio = quitar ? null : Number(dto.salePrice);

        if (['falabella', 'mercadolibre', 'woocommerce'].includes(link.marketplace)) {
            const nombreCanal = ({ falabella: 'Falabella', mercadolibre: 'Mercado Libre', woocommerce: 'WooCommerce' } as Record<string, string>)[link.marketplace];
            const base = link.priceOverride != null && Number(link.priceOverride) > 0 ? Number(link.priceOverride) : Number(product.price);
            if (precio !== null && !(precio > 0 && precio < base)) {
                throw new BadRequestException(`El descuento debe ser mayor que 0 y menor que el precio regular en ${nombreCanal} (${base.toFixed(2)}).`);
            }
            // Mercado Libre y WooCommerce no admiten un descuento sin fecha de fin (Falabella lo acepta por compatibilidad con lo ya cargado).
            if (precio !== null && link.marketplace !== 'falabella' && !fin) throw new BadRequestException('El descuento necesita una fecha de fin (AAAA-MM-DD).');
            // Con el modo revisión el descuento espera aprobación: aprobarlo lo guarda en esta cuenta y lo manda a su canal.
            if (await this.changeRequests.isReviewMode(scope.storeId)) {
                await this.changeRequests.createPromoRequest(scope, product, {
                    marketplace: link.marketplace,
                    connectionId: link.connection.id,
                    previous: link.salePriceOverride != null ? String(Number(link.salePriceOverride)) : '',
                    next: valorDeDescuento(precio === null ? { precio: null } : { precio, desde: inicio, hasta: fin }),
                });
                return {
                    pending: 1,
                    message: precio === null
                        ? 'Quitar el descuento de esta cuenta quedó en revisión: apruébalo en el Tablero (o en Revisión).'
                        : `Descuento ${precio} en revisión: apruébalo en el Tablero (o en Revisión) para mandarlo a ${nombreCanal}.`,
                };
            }
            link.salePriceOverride = precio as any;
            link.saleStartOverride = inicio as any;
            link.saleEndOverride = fin as any;
            // Lo pide una persona: un rechazo anterior no impide volver a intentarlo.
            if (esRechazo(link.lastPromoSynced)) link.lastPromoSynced = null;
            await this.listingLinkRepository.save(link);
            // Falabella no quita un descuento ya enviado desde aquí; Mercado Libre y WooCommerce sí: el siguiente envío lo retira.
            if (precio === null && link.marketplace === 'falabella') return { message: 'Descuento propio quitado de Synkro. Si ya estaba en Falabella, quítalo también desde el Seller Center.' };
            await this.syncQueue.add('inventory', { productId: product.id, userId: scope.userId, marketplace: link.marketplace, connectionId: link.connection.id });
            return { message: precio === null ? `Descuento propio quitado; se retira de ${nombreCanal} en unos minutos.` : `Descuento guardado y enviado a ${nombreCanal}. Puede tardar unos minutos en verse.` };
        }

        // Ripley
        if (process.env.RIPLEY_PUSH_ENABLED !== 'true' || !skuPermitidoParaRipley(product.sku)) {
            throw new BadRequestException('El envío a Ripley todavía no está habilitado para este SKU.');
        }
        if (process.env.RIPLEY_PUSH_PRICE !== 'true') throw new BadRequestException('El envío de precios y descuentos a Ripley todavía no está habilitado.');
        const lista = link.regularPrice ?? link.lastPriceSynced;
        const actual = link.salePrice != null ? Number(link.salePrice) : null;
        let pedido: DescuentoPedido;
        if (precio === null) {
            if (actual === null) throw new BadRequestException('Esa oferta no tiene un descuento en Ripley.');
            pedido = { precio: null };
        } else {
            if (lista == null) throw new BadRequestException('Todavía no se leyó el precio de esa oferta: pulsa «Actualizar ahora» y vuelve a intentarlo.');
            if (!(precio > 0 && precio < Number(lista))) {
                throw new BadRequestException(`El descuento debe ser mayor que 0 y menor que el precio de lista en Ripley (${Number(lista).toFixed(2)}).`);
            }
            if (actual !== null && actual === precio && !inicio && !fin) throw new BadRequestException(`Esa oferta ya tiene ese descuento (${precio}).`);
            pedido = { precio, desde: inicio, hasta: fin };
        }

        if (await this.changeRequests.isReviewMode(scope.storeId)) {
            await this.changeRequests.createPromoRequest(scope, product, {
                marketplace: link.marketplace,
                connectionId: link.connection.id,
                previous: actual !== null ? String(actual) : '',
                next: valorDeDescuento(pedido),
            });
            return {
                pending: 1,
                message: pedido.precio === null
                    ? 'Quitar el descuento en revisión: apruébalo en la pestaña Revisión para quitarlo en Ripley.'
                    : `Descuento en revisión: apruébalo en la pestaña Revisión para mandar ${pedido.precio} a Ripley.`,
            };
        }
        await this.syncQueue.add('inventory', { productId: product.id, userId: scope.userId, marketplace: 'ripley', connectionId: link.connection.id, conDescuento: true, descuento: pedido });
        return { message: pedido.precio === null ? 'Quitando el descuento en Ripley.' : `Enviando el descuento ${pedido.precio} a Ripley.` };
    }

    /**
     * Reenvío a varias publicaciones a la vez: de stock (por defecto) o de precio (solo Ripley). Cada una sigue las reglas del
     * reenvío individual; una que se omite (pausada, ya al día, con rebaja, Ripley no habilitado…) no frena a las demás.
     */
    async resendListingsStock(scope: SyncScope, listingIds: string[], campo: 'stock' | 'price' = 'stock') {
        const ids = [...new Set((listingIds ?? []).map((i) => String(i).trim()).filter(Boolean))];
        if (!ids.length) throw new BadRequestException('Elige al menos una publicación.');
        if (ids.length > 200) throw new BadRequestException('Son demasiadas a la vez: elige hasta 200.');
        const r = { enviados: 0, enRevision: 0, omitidos: [] as { listingId: string; motivo: string }[] };
        for (const id of ids) {
            try {
                const res = campo === 'price' ? await this.resendListingPrice(scope, id) : await this.resendListingStock(scope, id);
                if (res.pending) r.enRevision++; else r.enviados++;
            } catch (error: any) {
                r.omitidos.push({ listingId: id, motivo: String(error?.message ?? 'No se pudo reenviar.').slice(0, 200) });
            }
        }
        return r;
    }

    /** Programa el envío de stock y precio (con su descuento) de un producto a una cuenta de un canal. */
    async programarEnvioDeInventario(userId: string, productId: string, marketplace: string, connectionId: string, opciones: { conPrecio?: boolean; conStock?: boolean; conDescuento?: boolean; descuento?: { precio: number | null; desde?: string | null; hasta?: string | null } } = {}): Promise<void> {
        await this.syncQueue.add('inventory', { productId, userId, marketplace, connectionId, ...opciones });
    }

    /** Executed by the queue processor: pushes current stock/price to Mercado Libre. */
    async pushInventoryToMeli(productId: string, connectionId?: string, intentoDeDescuento = 0): Promise<ResultadoDelDescuento | void> {
        const product = await this.productRepository.findOne({ where: { id: productId } });
        const link = await this.listingLinkRepository.findOne({
            where: {
                marketplace: 'mercadolibre',
                product: { id: productId },
                syncStatus: In(['published', 'paused']),
                ...(connectionId ? { connection: { id: connectionId } } : {}),
            },
            relations: { connection: true },
        });
        if (!product || !link || !link.connection) return;
        if (link.pausedByUser) return; // pausada por el usuario: no se toca hasta que la reanude

        let descuento: ResultadoDelDescuento = {};
        try {
            const connection = await this.getValidConnectionById(link.connection.id);
            // Con variantes, Mercado Libre pide stock y precio de CADA variante:
            // mandarlos a nivel de publicación lo rechaza.
            const precio = preciosParaCanal(product, link).price; // el fijado para esta cuenta o, si no hay, el del producto
            await this.meliApi.updateItem(
                connection.accessToken,
                link.externalId,
                link.variationId
                    ? { variations: [{ id: link.variationId, available_quantity: product.stock, price: precio }] }
                    : { available_quantity: product.stock, price: precio },
            );
            // Subir el precio quita los descuentos en Mercado Libre: lo que se había puesto ya no cuenta.
            const subioElPrecio = link.lastPriceSynced != null && Number(precio) > Number(link.lastPriceSynced);
            if (subioElPrecio) link.lastPromoSynced = null;
            link.lastStockSynced = product.stock;
            link.lastPriceSynced = precio as any;
            link.lastSyncedAt = new Date();
            link.lastError = null as any;
            descuento = await this.sincronizarDescuentoMeli(connection.accessToken, link, product, Number(precio), intentoDeDescuento);
        } catch (error: any) {
            link.lastError = this.describeApiError(error);
            await this.listingLinkRepository.save(link);
            throw error;
        }
        await this.listingLinkRepository.save(link);
        return descuento;
    }

    /** Vuelve a mandar más tarde un descuento que Mercado Libre aún no admitía. */
    async reintentarDescuentoMeli(datos: Record<string, any>, intento: number): Promise<void> {
        await this.syncQueue.add('inventory', { ...datos, intentoDeDescuento: intento }, { delay: ESPERAS_DE_DESCUENTO_MELI_MS[intento - 1] ?? ESPERAS_DE_DESCUENTO_MELI_MS.at(-1) });
    }

    /**
     * Pone, reemplaza o quita el descuento general en UNA publicación de Mercado Libre (solo con MELI_PROMOS_ACTIVAS=true).
     * Un descuento largo se reparte en promociones de hasta 14 días; esto crea la del día y el repaso diario pasa a la siguiente.
     * Nunca hace fallar el envío de stock y precio: si el descuento no entra, se deja el motivo en el enlace.
     */
    private async sincronizarDescuentoMeli(accessToken: string, link: ListingLink, product: Product, precio: number, intento = 0): Promise<ResultadoDelDescuento> {
        if (!promosMeliActivas() || !link.externalId) return {};
        let firmaIntentada: string | null = null;
        // Se acaba de quitar el descuento anterior (en este envío o en el que programó este reintento).
        let trasQuitar = intento > 0;
        try {
            const precios = preciosParaCanal(product, link);
            // Lo que Mercado Libre ya muestra por su cuenta no es del descuento general: no se toca.
            const promo = precios.origen.promo === 'canal' ? null : precios.promo;
            const plan = planDeDescuentoMeli({ precio, promo, ultima: link.lastPromoSynced, hoy: hoyEnLima(), maxDias: maxDiasPromoMeli() });
            if (plan.tipo === 'nada') {
                // Mercado Libre ya rechazó este descuento: el aviso se mantiene a la vista aunque el envío de stock y precio lo haya limpiado.
                if (plan.rechazada) { link.lastError = MENSAJE_DESCUENTO_RECHAZADO_MELI; return { motivo: MENSAJE_DESCUENTO_RECHAZADO_MELI }; }
                // Sin descuento que aplicar, un rechazo anotado ya no tiene sentido: se limpia (y con él, el aviso).
                else if (!promo && esRechazo(link.lastPromoSynced)) link.lastPromoSynced = null;
                // La promoción ya puesta sigue en curso: se anota su precio (el tablero lo muestra tachado) sin depender de la lectura del listado.
                else {
                    const enCurso = precioDeLaPromocionActiva(link.lastPromoSynced, hoyEnLima());
                    if (enCurso !== null) link.salePrice = enCurso as any;
                }
                return {};
            }
            if (plan.tipo === 'poner') firmaIntentada = plan.firma;

            if (plan.tipo === 'poner' && link.variationId) {
                // Las variantes comparten la publicación: si otra ya tiene este mismo tramo, no se repite.
                const hermana = await this.listingLinkRepository.findOne({ where: { marketplace: 'mercadolibre', externalId: link.externalId, lastPromoSynced: plan.firma } });
                if (hermana && hermana.id !== link.id) { link.lastPromoSynced = plan.firma; return {}; }
            }
            if (plan.tipo === 'quitar' || ('quitarAntes' in plan && plan.quitarAntes)) {
                await this.meliApi.quitarDescuento(accessToken, link.externalId);
                // El anterior ya no está: si lo siguiente falla, no se puede dar por puesto.
                link.lastPromoSynced = null;
                link.salePrice = null as any;
                trasQuitar = true;
            }
            if (plan.tipo === 'poner') {
                const nuevo = { dealPrice: plan.dealPrice, desde: plan.desde, hasta: plan.hasta };
                try {
                    await this.meliApi.aplicarDescuento(accessToken, link.externalId, nuevo);
                } catch (error: any) {
                    if (!trasQuitar || !this.sinCandidatos(error)) throw error;
                    await new Promise((listo) => setTimeout(listo, PAUSA_TRAS_QUITAR_DESCUENTO_MS));
                    await this.meliApi.aplicarDescuento(accessToken, link.externalId, nuevo);
                }
                link.lastPromoSynced = plan.firma;
                // Ya en curso: el tablero lo muestra con el precio regular tachado, como en los demás canales.
                link.salePrice = (plan.desde <= hoyEnLima() ? plan.dealPrice : null) as any;
            } else {
                link.lastPromoSynced = null;
                link.salePrice = null as any;
                if (plan.tipo === 'omitir') {
                    link.lastError = `Descuento no aplicado en Mercado Libre: ${plan.motivo}`.slice(0, 300);
                    return { motivo: link.lastError! };
                }
            }
            return {};
        } catch (error: any) {
            console.warn(`[Sync] Descuento de Mercado Libre (${link.externalId}): ${error?.message}`);
            if (this.sinCandidatos(error) && trasQuitar && intento < ESPERAS_DE_DESCUENTO_MELI_MS.length) {
                link.lastError = 'Se quitó el descuento anterior y Mercado Libre aún no admite el nuevo: se vuelve a enviar solo en unos minutos.';
                return { motivo: link.lastError!, reintentar: true };
            }
            if (this.sinCandidatos(error)) {
                // La publicación no es candidata a descuentos: se anota para no insistir cada día.
                if (firmaIntentada) link.lastPromoSynced = rechazoDe(firmaIntentada, hoyEnLima());
                link.salePrice = null as any;
                link.lastError = MENSAJE_DESCUENTO_RECHAZADO_MELI;
            } else {
                const motivo = this.describeApiError(error);
                link.lastError = (/CREDIBILITY/i.test(motivo)
                    ? 'Descuento no aplicado en Mercado Libre: no considera creíble ese precio con descuento frente al historial de la publicación. Prueba con un descuento menor.'
                    : `Descuento no aplicado en Mercado Libre: ${motivo}`).slice(0, 300);
            }
            return { motivo: link.lastError! };
        }
    }

    private sinCandidatos(error: any): boolean {
        return /No candidates found/i.test(String(error?.message ?? '') + ' ' + String(error?.response?.data?.message ?? ''));
    }

    /**
     * Repaso diario: pasa cada publicación de Mercado Libre con descuento al tramo que le toca hoy (las promociones duran 14 días)
     * y quita las de los descuentos que terminaron o se borraron. Se encola un envío por publicación para repartir la carga.
     */
    async renovarDescuentosMeli(): Promise<{ revisadas: number }> {
        if (!promosMeliActivas()) return { revisadas: 0 };
        const enlaces = await this.listingLinkRepository.find({
            where: { marketplace: 'mercadolibre', syncStatus: 'published', pausedByUser: false },
            relations: { product: true, connection: { owner: true } },
        });
        let revisadas = 0;
        for (const e of enlaces) {
            const conDescuento = e.product?.salePrice != null || e.salePriceOverride != null || !!e.lastPromoSynced;
            if (!conDescuento || !e.connection) continue;
            await this.syncQueue.add('inventory', { productId: e.product.id, userId: e.connection.owner?.id, marketplace: 'mercadolibre', connectionId: e.connection.id });
            revisadas++;
        }
        return { revisadas };
    }

    /**
     * Ejecutado por la cola: empuja a Falabella el stock y precio actuales.
     *
     * Solo se manda lo que cambió respecto a la última sincronización, porque
     * cada feed gasta una de las 50 llamadas seguidas que admite Falabella.
     * Los valores quedan anotados en el enlace al enviarse; si el feed
     * resulta fallido, checkFalabellaFeed los borra para que el desajuste
     * quede a la vista en lugar de aparentar que todo está al día.
     */
    async pushInventoryToFalabella(
        productId: string,
        connectionId?: string,
    ): Promise<{ status: string; feeds: string[] }> {
        const product = await this.productRepository.findOne({ where: { id: productId } });
        const link = await this.listingLinkRepository.findOne({
            where: {
                marketplace: 'falabella',
                product: { id: productId },
                syncStatus: In(['published', 'paused']),
                ...(connectionId ? { connection: { id: connectionId } } : {}),
            },
            relations: { connection: { owner: true } },
        });
        if (!product || !link || !link.connection) return { status: 'omitido', feeds: [] };
        if (link.pausedByUser) return { status: 'pausada', feeds: [] }; // pausada con stock 0: un envío normal la reactivaría

        const { precio, precioCambio, stockCambio, promo, firmaPromo, promoCambio } = this.cambiosParaFalabella(product, link);
        if (!precioCambio && !stockCambio && !promoCambio) return { status: 'sin-cambios', feeds: [] };

        // El SKU del vendedor es lo que casa con la ficha de Falabella.
        const sellerSku = product.sku;
        const feeds: string[] = [];
        const ownerId = link.connection.owner.id;

        try {
            const credentials = await this.getFalabellaCredentials(link.connection.id);
            const opts = { operatorCode: this.falabellaOperatorCode };

            if (precioCambio || promoCambio) {
                feeds.push(await this.registrarFeedFalabella(
                    ownerId, link.connection.id, 'ProductUpdate', sellerSku,
                    await this.falabellaApi.updatePrice(credentials, sellerSku, precio, {
                        ...opts,
                        promo: promo ? { salePrice: promo.salePrice, saleStart: promo.start, saleEnd: promo.end } : undefined,
                    }),
                ));
            }
            if (stockCambio) {
                feeds.push(await this.registrarFeedFalabella(
                    ownerId, link.connection.id, 'UpdateStock', sellerSku,
                    await this.falabellaApi.updateStock(credentials, [{ sellerSku, quantity: product.stock }], opts),
                ));
            }
        } catch (error: any) {
            link.lastError = this.describeApiError(error);
            await this.listingLinkRepository.save(link);
            throw error;
        }

        if (precioCambio) link.lastPriceSynced = precio as any;
        if (promoCambio) link.lastPromoSynced = firmaPromo;
        if (stockCambio) link.lastStockSynced = product.stock;
        link.lastSyncedAt = new Date();
        link.lastError = null as any;
        await this.listingLinkRepository.save(link);

        return { status: 'enviado', feeds };
    }

    /**
     * Qué hay que mandarle a Falabella de este producto: lo que cambió respecto a la última sincronización.
     * El precio es el de ESTA cuenta (el fijado para el canal o, si no hay, el del producto).
     */
    private cambiosParaFalabella(product: Product, link: ListingLink) {
        const precios = preciosParaCanal(product, link);
        const precio = precios.price;
        const precioCambio =
            link.lastPriceSynced === null || link.lastPriceSynced === undefined ||
            Number(link.lastPriceSynced) !== precio;
        const stockCambio = link.lastStockSynced !== product.stock;
        // Promoción: solo se envía cuando hay una válida y distinta de la última enviada (quitarla se hace en el Seller Center).
        // Si lo único que hay es el descuento que el canal ya muestra, no cuenta como un cambio, pero viaja con el precio para no quitarlo.
        const promo = precios.promo;
        const firmaPromo = firmaDePromo(promo);
        const promoCambio = !!promo && precios.origen.promo !== 'canal' && (link.lastPromoSynced ?? '') !== firmaPromo;
        return { precio, precioCambio, stockCambio, promo, firmaPromo, promoCambio };
    }

    /**
     * Ejecutado por la cola con varios productos a la vez: UN feed de precio y UN feed de stock para todos
     * (el llamador los manda en tandas de hasta 100), en vez de un feed por producto. Falabella admite pocos feeds seguidos y rechaza el resto con un 429.
     * Devuelve qué pasó con cada producto; `limitado` indica que Falabella pidió esperar (esos productos NO se dan por enviados).
     */
    async pushInventoryLoteFalabella(
        productIds: string[],
        connectionId: string,
    ): Promise<{ porProducto: Map<string, { status: 'enviado' | 'sin-cambios' | 'omitido' | 'pausada' | 'error' | 'limitado'; message?: string }>; limitado: boolean }> {
        const porProducto = new Map<string, { status: 'enviado' | 'sin-cambios' | 'omitido' | 'pausada' | 'error' | 'limitado'; message?: string }>();
        const unicos = [...new Set(productIds)];
        if (!unicos.length) return { porProducto, limitado: false };

        const enlaces = await this.listingLinkRepository.find({
            where: { marketplace: 'falabella', product: { id: In(unicos) }, syncStatus: In(['published', 'paused']), connection: { id: connectionId } },
            relations: { product: true, connection: { owner: true } },
        });
        const porId = new Map(enlaces.map((l) => [l.product.id, l]));

        const precios: { link: ListingLink; sku: string; item: { sellerSku: string; price: number; salePrice?: number | null; saleStart?: string | null; saleEnd?: string | null } }[] = [];
        const stocks: { link: ListingLink; sku: string }[] = [];
        for (const id of unicos) {
            const link = porId.get(id);
            if (!link || !link.connection || !link.product) { porProducto.set(id, { status: 'omitido' }); continue; }
            if (link.pausedByUser) { porProducto.set(id, { status: 'pausada' }); continue; }
            const c = this.cambiosParaFalabella(link.product, link);
            if (!c.precioCambio && !c.stockCambio && !c.promoCambio) { porProducto.set(id, { status: 'sin-cambios' }); continue; }
            if (c.precioCambio || c.promoCambio) {
                precios.push({ link, sku: link.product.sku, item: { sellerSku: link.product.sku, price: c.precio, ...(c.promo ? { salePrice: c.promo.salePrice, saleStart: c.promo.start, saleEnd: c.promo.end } : {}) } });
            }
            if (c.stockCambio) stocks.push({ link, sku: link.product.sku });
            // Se da por enviado cuando entran sus feeds; si Falabella pide esperar, pasa a «limitado».
            porProducto.set(id, { status: 'enviado' });
        }

        const conexion = enlaces.find((l) => l.connection)?.connection;
        if (!conexion || (!precios.length && !stocks.length)) return { porProducto, limitado: false };
        const ownerId = conexion.owner.id;
        const marcarLimitado = (ids: string[]) => ids.forEach((id) => porProducto.set(id, { status: 'limitado' }));
        let limitado = false;
        let credentials: Awaited<ReturnType<SyncService['getFalabellaCredentials']>>;
        try {
            credentials = await this.getFalabellaCredentials(connectionId);
        } catch (error: any) {
            for (const id of unicos) if (porProducto.get(id)?.status === 'enviado') porProducto.set(id, { status: 'error', message: this.describeApiError(error) });
            return { porProducto, limitado: false };
        }
        const opts = { operatorCode: this.falabellaOperatorCode };
        const esLimite = (e: any) => /429|too many attempts/i.test(String(e?.message ?? e));

        // Precio y promoción: un solo feed.
        if (precios.length) {
            try {
                const skus = precios.map((p) => p.sku);
                const feedId = await this.falabellaApi.updatePrices(credentials, precios.map((p) => p.item), opts);
                await this.registrarFeedFalabella(ownerId, connectionId, 'ProductUpdate', skus, feedId);
                for (const p of precios) {
                    const c = this.cambiosParaFalabella(p.link.product, p.link);
                    if (c.precioCambio) p.link.lastPriceSynced = c.precio as any;
                    if (c.promoCambio) p.link.lastPromoSynced = c.firmaPromo;
                }
            } catch (error: any) {
                if (esLimite(error)) { limitado = true; marcarLimitado(precios.map((p) => p.link.product.id)); }
                else for (const p of precios) { porProducto.set(p.link.product.id, { status: 'error', message: this.describeApiError(error) }); p.link.lastError = this.describeApiError(error); }
            }
        }
        // Stock: otro feed (si el de precio ya fue limitado, no se insiste).
        if (stocks.length && !limitado) {
            try {
                const feedId = await this.falabellaApi.updateStock(credentials, stocks.map((s) => ({ sellerSku: s.sku, quantity: s.link.product.stock })), opts);
                await this.registrarFeedFalabella(ownerId, connectionId, 'UpdateStock', stocks.map((s) => s.sku), feedId);
                for (const s of stocks) s.link.lastStockSynced = s.link.product.stock;
            } catch (error: any) {
                if (esLimite(error)) { limitado = true; marcarLimitado(stocks.map((s) => s.link.product.id)); }
                else for (const s of stocks) { porProducto.set(s.link.product.id, { status: 'error', message: this.describeApiError(error) }); s.link.lastError = this.describeApiError(error); }
            }
        } else if (stocks.length && limitado) {
            marcarLimitado(stocks.map((s) => s.link.product.id));
        }

        const ahora = new Date();
        const tocados = new Set([...precios, ...stocks].map((x) => x.link));
        for (const l of tocados) {
            const estado = porProducto.get(l.product.id)?.status;
            if (estado === 'enviado') { l.lastSyncedAt = ahora; l.lastError = null as any; }
        }
        await this.listingLinkRepository.save([...tocados]);
        return { porProducto, limitado };
    }

    /** Anota un feed de actualización (de uno o de varios SKU) y programa la consulta de su resultado. */
    async registrarFeedFalabella(
        userId: string,
        connectionId: string,
        action: 'ProductUpdate' | 'UpdateStock' | 'ProductRemove',
        sku: string | string[],
        externalFeedId: string,
    ): Promise<string> {
        const skus = Array.isArray(sku) ? sku : [sku];
        const feed = await this.feedRepository.save(this.feedRepository.create({
            marketplace: 'falabella',
            externalFeedId,
            action,
            skus,
            status: 'pending',
            totalRecords: skus.length,
            owner: { id: userId } as any,
            connection: { id: connectionId } as any,
        }));
        await this.syncQueue.add('falabella-feed', { feedRecordId: feed.id, userId }, { delay: 30_000 });
        return externalFeedId;
    }

    /**
     * Aplica el resultado de un feed de precio o stock. A diferencia del alta,
     * aquí la ficha ya está publicada: un fallo no cambia su estado, solo
     * deja el motivo en el enlace y borra el dato que no llegó a Falabella.
     */
    private async aplicarResultadoActualizacion(
        feed: MarketplaceFeed,
        userId: string,
        connectionId: string,
        erroresPorSku: Map<string, string>,
        estado: { failedRecords: number; errors: { sku?: string; message: string }[] },
    ) {
        // Un feed que termina en error sin detalle por SKU falla entero.
        const falloTotal =
            (/error|canceled/i.test(feed.status) || estado.failedRecords > 0) && erroresPorSku.size === 0;

        for (const sku of feed.skus || []) {
            // Se busca por el SKU del producto: en fichas importadas el externalId es el ShopSku.
            const link = await this.listingLinkRepository.findOne({
                where: { connection: { id: connectionId }, product: { sku } },
            });
            if (!link) continue;

            const error = erroresPorSku.get(sku) ?? (falloTotal ? `El lote ${feed.action} terminó con error.` : undefined);
            if (error) {
                link.lastError = error;
                // Falabella no aceptó el retiro: la ficha sigue ahí, así que vuelve a mostrarse como publicada.
                if (feed.action === 'ProductRemove' && link.syncStatus === 'removed') link.syncStatus = 'published';
                if (feed.action === 'UpdateStock') link.lastStockSynced = null as any;
                if (feed.action === 'ProductUpdate') link.lastPriceSynced = null as any;
            } else {
                link.lastError = null as any;
            }
            await this.listingLinkRepository.save(link);
        }

        if (estado.failedRecords > 0 || falloTotal) {
            const detalle = estado.errors.slice(0, 3).map(e => `${e.sku ? e.sku + ': ' : ''}${e.message}`).join(' — ');
            await this.notifications.notify(userId, {
                type: 'publish-error',
                severity: 'error',
                title: feed.action === 'UpdateStock'
                    ? 'Falabella no aceptó un cambio de stock'
                    : feed.action === 'ProductRemove'
                        ? 'Falabella no aceptó quitar un producto'
                        : 'Falabella no aceptó un cambio de precio',
                body: detalle || 'Revisa el detalle del lote en Marketplaces.',
                marketplace: 'falabella',
                meta: { feedId: feed.externalFeedId, errors: estado.errors.slice(0, 10) },
            });
        }
        return { status: feed.status };
    }

    // ─────────────────────────────────────────────────────────────
    // Falabella: pedidos entrantes por webhook
    // ─────────────────────────────────────────────────────────────

    /** Eventos que nos interesan: una venta nueva y los cambios de estado. */
    private readonly FALABELLA_EVENTS = ['onOrderCreated', 'onOrderItemsStatusChanged', 'onFeedCompleted', 'onProductQcStatusChanged'];

    /** URL pública de este servidor, a la que Falabella enviará los avisos. */
    private get publicApiUrl(): string {
        return (process.env.PUBLIC_API_URL || '').replace(/\/+$/, '');
    }

    /**
     * Da de alta el webhook de Falabella para esta cuenta.
     *
     * Falabella no firma sus llamadas ni manda ninguna credencial, así que la
     * identidad viaja en la propia URL: cada cuenta recibe una dirección con
     * un testigo aleatorio que solo conoce ella. Eso resuelve dos cosas a la
     * vez — saber de qué vendedor es el aviso, y que nadie de fuera pueda
     * inventarse ventas llamando a nuestro endpoint.
     *
     * Se AÑADE a los webhooks existentes. La cuenta de este vendedor ya tiene
     * uno apuntando a Yuju; borrarlo le dejaría sin recibir sus ventas allí
     * mientras dure la convivencia entre ambos sistemas.
     */
    async registerFalabellaWebhook(scope: SyncScope, connectionId?: string) {
        if (!this.publicApiUrl) {
            throw new BadRequestException(
                'Falta configurar PUBLIC_API_URL: sin la dirección pública de este servidor, ' +
                'Falabella no sabría dónde avisar de las ventas.',
            );
        }

        const connection = await this.resolveConnection(scope.storeId, 'falabella', connectionId);
        return this.registrarAvisosDeFalabella(connection);
    }

    /** Da de alta (o pone al día) el webhook de una cuenta de Falabella. */
    private async registrarAvisosDeFalabella(connection: MarketplaceConnection) {
        const credentials = { userId: connection.externalUserId, apiKey: connection.accessToken };

        // El testigo se conserva entre llamadas: si ya había uno, se reutiliza
        // para no dejar huérfano el webhook que Falabella ya conoce.
        const secrets = (connection.secrets as any) || {};
        const token: string = secrets.webhookToken || randomUUID();
        const callbackUrl = `${this.publicApiUrl}/api/v1/sync/webhooks/falabella/${token}`;

        const existentes = await this.falabellaApi.getWebhooks(credentials);
        const ajenos = existentes.filter(w => w.CallbackUrl !== callbackUrl);
        const yaEsta = existentes.find(w => w.CallbackUrl === callbackUrl);

        // Un aviso registrado antes de que se añadieran más eventos (envíos terminados, calidad) se vuelve a crear con todos.
        const eventosDelAviso = JSON.stringify(yaEsta?.Events ?? '');
        const completo = !!yaEsta && this.FALABELLA_EVENTS.every(e => eventosDelAviso.includes(e));
        if (yaEsta && !completo) await this.falabellaApi.deleteWebhook(credentials, yaEsta.WebhookId);

        let webhookId = completo ? yaEsta?.WebhookId : undefined;
        if (!completo) {
            webhookId = await this.falabellaApi.createWebhook(
                credentials,
                callbackUrl,
                this.FALABELLA_EVENTS,
            );
        }

        connection.secrets = { ...secrets, webhookToken: token, webhookId };
        await this.connectionRepository.save(connection);

        return {
            message: completo
                ? 'Los avisos de Falabella ya estaban configurados.'
                : 'Falabella avisará a Synkro de cada venta nueva, de cada envío terminado y de cada cambio de calidad de las fichas.',
            callbackUrl,
            otrosWebhooks: ajenos.map(w => w.CallbackUrl),
        };
    }

    /**
     * Al arrancar, las cuentas de Falabella sin aviso (o con uno antiguo) lo reciben. Es una consulta por cuenta y
     * no hace nada si ya está completo. Sin PUBLIC_API_URL no se puede registrar: Falabella no sabría dónde avisar.
     */
    async asegurarAvisosDeFalabella(): Promise<void> {
        if (!this.publicApiUrl) {
            console.warn('[Sync] PUBLIC_API_URL no está definida: Falabella no puede avisar de ventas, envíos terminados ni cambios de calidad (se sigue consultando cada pocos minutos).');
            return;
        }
        try {
            const cuentas = await this.connectionRepository.find({ where: { marketplace: 'falabella', status: 'active' }, relations: { owner: true, store: true } });
            for (const cuenta of cuentas) {
                try {
                    await this.registrarAvisosDeFalabella(await this.getValidConnectionById(cuenta.id));
                } catch (error: any) {
                    console.warn(`[Sync] No se pudo dejar al día el aviso de Falabella de ${cuenta.externalUserId}: ${error?.message}`);
                }
            }
        } catch (error: any) {
            console.warn(`[Sync] Avisos de Falabella: ${error?.message}`);
        }
    }

    /** Las fotos viajan dentro del alta de Falabella (por defecto). FALABELLA_IMAGES_IN_CREATE=0 vuelve al envío aparte. */
    private get fotosEnElAlta(): boolean {
        return process.env.FALABELLA_IMAGES_IN_CREATE !== '0';
    }

    /** ¿El enlace se creó o cambió hace poco? Cuenta lo último entre el último envío terminado y el último cambio (un envío en curso aún no tiene fecha de término). */
    private esReciente(enlace: ListingLink, ventanaMs: number): boolean {
        const marcas = [enlace.lastSyncedAt, enlace.updatedAt].map(f => (f ? new Date(f).getTime() : 0));
        return Date.now() - Math.max(...marcas) < ventanaMs;
    }

    /** Tiempo tras crear la ficha en que un rechazo por falta de fotos se considera pasajero (las fotos van en otro envío). */
    private static readonly VENTANA_FOTOS_MS = 40 * 60_000;
    /** Cada cuánto se vuelve a mirar una ficha rechazada por fotos, y cuántas veces como máximo (10 × 4 min = la ventana de arriba). */
    private static readonly REINTENTO_QC_MS = 4 * 60_000;
    private static readonly MAX_REVISIONES_DE_FOTOS = 10;

    /**
     * Pone al día el estado de calidad de fichas concretas (o de las que esperan, si no se dice cuáles). Lo dispara
     * el aviso «cambió la calidad de un producto»: aprobada → publicada; rechazada → error con su motivo.
     */
    async refreshFalabellaQc(connectionId: string, skus: string[] = [], intento = 0): Promise<{ aprobadas: number; rechazadas: number }> {
        const conexion = await this.getValidConnectionById(connectionId);
        const credenciales = this.credentialsOf(conexion);
        const enlaces = await this.listingLinkRepository.find({
            where: { connection: { id: connectionId }, marketplace: 'falabella' },
            relations: { product: true, connection: { owner: true } },
        });
        const lista = skus.length
            ? enlaces.filter(e => skus.map(x => x.trim().toLowerCase()).includes(e.product.sku.trim().toLowerCase()))
            : enlaces.filter(e => e.syncStatus === 'pending' || e.syncStatus === 'error');
        if (!lista.length) return { aprobadas: 0, rechazadas: 0 };

        const estados = await this.falabellaApi.getQcStates(credenciales, lista.map(e => e.product.sku));
        const porSku = new Map(estados.map(e => [e.sku.toLowerCase(), e]));
        let aprobadas = 0;
        let rechazadas = 0;
        for (const enlace of lista) {
            const estado = porSku.get(enlace.product.sku.trim().toLowerCase());
            if (!estado) continue;
            const userId = enlace.connection?.owner?.id;
            if (estado.status === 'approved') await this.registrarAprobacion(enlace.product);
            if (estado.status === 'approved' && enlace.syncStatus !== 'published') {
                enlace.syncStatus = 'published';
                enlace.lastError = null as any;
                enlace.lastSyncedAt = new Date();
                await this.listingLinkRepository.save(enlace);
                aprobadas++;
                if (userId) await this.notifications.notify(userId, { type: 'publish', severity: 'success', title: `Falabella aprobó ${enlace.product.sku}`, body: 'La ficha pasó el control de calidad y ya está a la venta.', marketplace: 'falabella', meta: { productId: enlace.product.id } });
            } else if (estado.status === 'rejected' && /image/i.test(estado.reason) && intento < SyncService.MAX_REVISIONES_DE_FOTOS && this.esReciente(enlace, SyncService.VENTANA_FOTOS_MS)) {
                // Falabella revisa la ficha apenas se crea y la rechaza por «Images Missing» antes de recibir las fotos, que
                // van en un envío aparte. Es pasajero: se deja en proceso y se vuelve a mirar cuando las fotos ya hayan entrado.
                if (enlace.syncStatus !== 'pending') {
                    enlace.syncStatus = 'pending';
                    enlace.lastError = null as any;
                    await this.listingLinkRepository.save(enlace);
                }
                // Una sola revisión por SKU y ventana de 4 minutos (aunque varias cadenas coincidan) y con tope de intentos:
                // sin esto las cadenas se acumulaban y revisaban cientos de veces por hora, gastando llamadas de Falabella y Redis.
                const ventana = Math.floor(Date.now() / SyncService.REINTENTO_QC_MS) + 1;
                await this.syncQueue.add(
                    'falabella-qc',
                    { connectionId, skus: [enlace.product.sku], intento: intento + 1 },
                    { delay: SyncService.REINTENTO_QC_MS, jobId: `qc-fotos-${connectionId}-${enlace.product.sku}-${ventana}` },
                );
                // Respaldo: si aun con las fotos en el alta Falabella dice que faltan, se mandan aparte, una sola vez.
                const atributos: Record<string, any> = { ...((enlace.product.aiAttributes as any) || {}) };
                if (!atributos._fotosReenviadas && userId) {
                    atributos._fotosReenviadas = true;
                    await this.productRepository.update(enlace.product.id, { aiAttributes: atributos } as any);
                    enlace.product.aiAttributes = atributos as any;
                    await this.enviarImagenesAFalabella(connectionId, credenciales, userId, [enlace.product]);
                }
            } else if (estado.status === 'rejected' && /image/i.test(estado.reason) && userId && (enlace.product.images ?? []).some(i => i?.url)
                && decidirAutoReenvio((enlace.product.aiAttributes as any)?._fotosReenvio).accion !== 'rendirse') {
                // Fotos que Falabella aún no tiene: nadie debe tener que ocuparse. Synkro las reenvía solo, espaciado (30 min por producto, hasta
                // 5 veces y con pausa entre peticiones de la cuenta) y mantiene la ficha «en proceso». Solo si no entran tras todos los intentos
                // se muestra el error con su motivo.
                const decision = decidirAutoReenvio((enlace.product.aiAttributes as any)?._fotosReenvio);
                if (enlace.syncStatus !== 'pending') {
                    enlace.syncStatus = 'pending';
                    enlace.lastError = null as any;
                    await this.listingLinkRepository.save(enlace);
                }
                let minutos = decision.accion === 'esperar' ? decision.minutos : Math.round(ESPERA_ENTRE_REENVIOS_MS / 60_000);
                if (decision.accion === 'reenviar') {
                    const pausa = segundosParaOtraPeticion(this.ultimoReenvioDeFotos.get(connectionId));
                    if (pausa > 0) minutos = Math.max(1, Math.ceil(pausa / 60));
                    else {
                        await this.enviarImagenesAFalabella(connectionId, credenciales, userId, [enlace.product]);
                        this.ultimoReenvioDeFotos.set(connectionId, Date.now());
                        const atributos: Record<string, any> = { ...((enlace.product.aiAttributes as any) || {}) };
                        atributos._fotosReenvio = anotarReenvio(atributos._fotosReenvio);
                        await this.productRepository.update(enlace.product.id, { aiAttributes: atributos } as any);
                        enlace.product.aiAttributes = atributos as any;
                    }
                }
                const ventanaAuto = Math.floor(Date.now() / (minutos * 60_000)) + 1;
                await this.syncQueue.add(
                    'falabella-qc',
                    { connectionId, skus: [enlace.product.sku], intento: intento + 1 },
                    { delay: minutos * 60_000, jobId: `qc-fotos-auto-${connectionId}-${enlace.product.sku}-${ventanaAuto}` },
                );
            } else if (estado.status === 'rejected') {
                const avisoDeCategoria = esCategoriaNoHabilitada(estado.reason) ? await this.bloquearCategoriaDeTienda(enlace.product, String(estado.reason)) : null;
                const noHabilitada = !!avisoDeCategoria;
                const categoriaMala = !noHabilitada && esCategoriaEquivocada(estado.reason);
                if (categoriaMala) await this.descartarCategoria(enlace.product);
                const motivo = avisoDeCategoria ? avisoDeCategoria
                    : (estado.reason ? `Falabella rechazó la ficha: ${estado.reason}` : 'Falabella rechazó la ficha en su control de calidad.')
                    + (categoriaMala ? ' — Synkro descartó esa categoría. Falabella ya creó esta ficha: elimínala en el Seller Center y vuelve a publicar para que se elija otra.' : '');
                const cambio = enlace.syncStatus !== 'error' || enlace.lastError !== motivo;
                enlace.syncStatus = 'error';
                enlace.lastError = motivo;
                await this.listingLinkRepository.save(enlace);
                rechazadas++;
                if (cambio && userId) await this.notifications.notify(userId, { type: 'publish-error', severity: 'error', title: `Falabella rechazó ${enlace.product.sku}`, body: motivo.slice(0, 300), marketplace: 'falabella', meta: { productId: enlace.product.id } });
            }
        }
        return { aprobadas, rechazadas };
    }

    /**
     * Entrada pública de los avisos de Falabella.
     *
     * Se responde de inmediato y el trabajo real va a la cola: Falabella
     * reintenta durante 30 días si no recibe respuesta rápida, y no queremos
     * que una consulta lenta le haga pensar que fallamos.
     *
     * El contenido del aviso no se cree a ciegas: solo se usa como pista de
     * que "algo pasó". Los datos buenos se piden después a la API, que es la
     * fuente de verdad.
     */
    async handleFalabellaNotification(token: string, body: any): Promise<{ received: boolean }> {
        const connection = await this.findConnectionByWebhookToken(token);
        if (!connection) {
            console.warn('[Sync] Aviso de Falabella con un testigo desconocido. Se ignora.');
            return { received: true };
        }

        const evento = String(body?.event ?? body?.Event ?? body?.eventName ?? body?.type ?? '');
        const carga = body?.payload ?? body?.Payload ?? body ?? {};

        // Envío terminado: se comprueba al instante, sin esperar la próxima consulta periódica.
        if (/feed/i.test(evento)) {
            console.log(`[Sync] Aviso de Falabella «${evento}»: ${JSON.stringify(body).slice(0, 400)}`);
            const externalFeedId = String(carga?.FeedId ?? carga?.FeedID ?? carga?.feedId ?? carga?.Feed ?? '');
            const feed = externalFeedId ? await this.feedRepository.findOne({ where: { externalFeedId } }) : null;
            if (feed) {
                await this.syncQueue.add('falabella-feed', { feedRecordId: feed.id, userId: connection.owner.id, intento: 0 }, { delay: 3_000 });
            }
            return { received: true };
        }

        // Cambió la calidad de una ficha: aprobada o rechazada (con motivo).
        if (/qc|product/i.test(evento)) {
            console.log(`[Sync] Aviso de Falabella «${evento}»: ${JSON.stringify(body).slice(0, 400)}`);
            const lista = [].concat(carga?.SellerSkus ?? carga?.SellerSku ?? carga?.SellerSKU ?? carga?.sellerSku ?? carga?.Sku ?? []) as unknown[];
            const skus = lista.map(x => String(x ?? '').trim()).filter(Boolean);
            await this.syncQueue.add('falabella-qc', { connectionId: connection.id, skus }, { delay: 3_000 });
            return { received: true };
        }

        await this.syncQueue.add('falabella-order', {
            userId: connection.owner.id,
            connectionId: connection.id,
            hint: body?.payload?.OrderId ?? body?.OrderId ?? null,
        });
        return { received: true };
    }

    /**
     * Busca la conexión a la que pertenece un testigo de webhook.
     * Los testigos viven cifrados, así que se comparan en memoria; son pocas
     * conexiones y esto evita guardarlos en claro solo para poder indexarlos.
     */
    private async findConnectionByWebhookToken(token: string): Promise<MarketplaceConnection | null> {
        if (!token) return null;
        const conexiones = await this.connectionRepository.find({
            where: { marketplace: 'falabella' },
            relations: { owner: true },
        });
        return conexiones.find(c => (c.secrets as any)?.webhookToken === token) ?? null;
    }

    /**
     * Trae los pedidos recientes de Falabella y aplica los que sean nuevos.
     *
     * Se consulta por fecha en vez de fiarse del aviso: así un webhook
     * perdido no deja una venta sin registrar, y sirve igual para ponerse al
     * día a mano después de una caída.
     */
    async processFalabellaOrders(
        ref: { userId: string; storeId?: string; connectionId?: string },
        options: { desdeHoras?: number; soloActualizar?: boolean; completarEnvios?: number } = {},
    ) {
        // Un aviso sin cuenta (encolado antes de este cambio) usa la primera
        // cuenta de Falabella del usuario.
        const connection = ref.connectionId
            ? await this.getValidConnectionById(ref.connectionId)
            : ref.storeId
                ? await this.resolveConnection(ref.storeId, 'falabella')
                : await this.getValidConnection(ref.userId, 'falabella');
        const credentials = { userId: connection.externalUserId, apiKey: connection.accessToken };
        const desde = new Date(Date.now() - (options.desdeHoras ?? 48) * 60 * 60 * 1000);

        // Por fecha de ACTUALIZACIÓN y no de creación: un pedido que se envió o se canceló hoy aparece aunque se haya
        // creado hace días (con la fecha de creación su estado se quedaba en «pendiente» para siempre).
        const pedidos: any[] = [];
        for (let offset = 0; offset < SyncService.FALABELLA_ORDERS_MAX; offset += 100) {
            const pagina = await this.falabellaApi.getOrders(credentials, { updatedAfter: desde, limit: 100, offset });
            pedidos.push(...pagina);
            if (pagina.length < 100) break;
        }

        const r = await this.registrarPedidosFalabella(ref.userId, connection, pedidos, false, !!options.soloActualizar, options.completarEnvios ?? 25);
        if (r.nuevos || r.actualizados) {
            console.log(`[Sync] Falabella: ${r.nuevos} pedidos nuevos, ${r.repetidos} ya registrados (${r.actualizados} con estado nuevo).`);
        }
        return { ...r, revisados: pedidos.length };
    }

    /**
     * Guarda los pedidos de Falabella que aún no están. Con `soloRegistro` solo
     * deja constancia de la venta (historial): ni baja el stock ni avisa, porque
     * esas ventas ya ocurrieron y el stock actual las refleja.
     */
    private async registrarPedidosFalabella(
        userId: string,
        connection: MarketplaceConnection,
        pedidos: any[],
        soloRegistro: boolean,
        soloExistentes = false,
        presupuestoDeEnvios = 25,
    ): Promise<{ nuevos: number; repetidos: number; completados: number; actualizados: number }> {
        const credentials = { userId: connection.externalUserId, apiKey: connection.accessToken };
        const monedaCuenta = connection.currency ?? undefined;
        let nuevos = 0;
        let repetidos = 0;
        let completados = 0;
        let actualizados = 0;

        for (const pedido of pedidos) {
            const externalId = String((pedido as any).OrderId ?? '');
            if (!externalId) continue;

            const yaRegistrado = await this.orderRepository.findOne({
                where: { marketplace: 'falabella', externalId },
            });
            if (yaRegistrado) {
                repetidos++;
                // El estado del pedido cambia en el canal (enviado, entregado, cancelado): se refleja aquí.
                if (await this.actualizarEstadoDePedido(yaRegistrado, estadosDePedidoFalabella(pedido))) actualizados++;
                // Ventas guardadas antes de que se registraran sus detalles
                // (cliente, envío...): se completan sin tocar el stock.
                if (!yaRegistrado.details) {
                    const lineas = await this.falabellaApi.getOrderItems(credentials, externalId);
                    const norm = normalizeFalabellaOrder(pedido, lineas, yaRegistrado.currency);
                    await this.orderRepository.update(yaRegistrado.id, {
                        orderNumber: norm.orderNumber,
                        customerName: norm.customerName,
                        shipByDate: norm.shipByDate,
                        details: norm.details as any,
                        items: norm.lines as any,
                        productsAmount: importeDeProductos(norm.lines, Number(yaRegistrado.totalAmount)),
                        ...norm.costs,
                    });
                    completados++;
                } else if (yaRegistrado.shippingType === 'sin_dato' && presupuestoDeEnvios > 0) {
                    // Ventas anteriores al registro del envío: se leen sus artículos para saber si fue retiro, envío gratis o pagado.
                    presupuestoDeEnvios--;
                    const lineas = await this.falabellaApi.getOrderItems(credentials, externalId);
                    await this.orderRepository.update(yaRegistrado.id, { ...costosFalabella(pedido, lineas) });
                }
                continue;
            }
            // Solo se corrigen estados: una venta que no teníamos no se crea (descontaría stock de algo ya ocurrido).
            if (soloExistentes) continue;

            const items = await this.falabellaApi.getOrderItems(credentials, externalId);
            // Falabella no siempre manda la moneda; si no viene, se usa la
            // del país de envío y, en último caso, la guardada al conectar.
            const moneda = resolverMoneda(
                (pedido as any).Currency,
                monedaDePais((pedido as any).AddressShipping?.Country),
                monedaCuenta,
            );
            const norm = normalizeFalabellaOrder(pedido, items, moneda);

            const guardada = await this.orderRepository.save(this.orderRepository.create({
                marketplace: 'falabella',
                externalId,
                owner: { id: userId } as any,
                store: connection.store ? ({ id: connection.store.id } as any) : null,
                connection: { id: connection.id } as any,
                totalAmount: Number((pedido as any).Price ?? (pedido as any).GrandTotal ?? 0),
                productsAmount: importeDeProductos(norm.lines, Number((pedido as any).Price ?? (pedido as any).GrandTotal ?? 0)),
                currency: moneda,
                itemsCount: Number((pedido as any).ItemsCount ?? items.length ?? 1),
                items: norm.lines as any,
                orderNumber: norm.orderNumber,
                customerName: norm.customerName,
                shipByDate: norm.shipByDate,
                details: norm.details as any,
                ...norm.costs,
                status: (estadosDePedidoFalabella(pedido) || 'pending').slice(0, 30),
                saleState: estadoDeVenta(estadosDePedidoFalabella(pedido)),
                // Falabella manda la fecha sin zona horaria (hora de Perú): leerla como hora universal la dejaba 5 horas antes.
                orderDate: fechaFalabella((pedido as any).CreatedAt, desfasePorMoneda(moneda)) ?? new Date(),
            }));
            nuevos++;
            // Una venta de antes de conectar la cuenta es historia: ni correo, ni aviso, ni stock (ya está reflejada en el stock traído).
            if (soloRegistro || ventaAnteriorALaConexion(connection, guardada.orderDate)) continue;
            void this.saleAlerts.notificar(guardada, 'Falabella');

            // El stock que había antes y el que quedó después de ESTA venta se
            // guardan en cada línea: es lo que permite auditar la venta luego.
            const efectos = await this.aplicarVentaFalabella(userId, connection, externalId, items, pedido);
            if (efectos.some(Boolean)) {
                await this.orderRepository.update(guardada.id, {
                    items: norm.lines.map((l, i) => (efectos[i] ? { ...l, ...efectos[i] } : l)) as any,
                });
            }
        }
        return { nuevos, repetidos, completados, actualizados };
    }

    /** Descuenta stock y avisa por cada línea vendida en Falabella. */
    private async aplicarVentaFalabella(
        userId: string,
        connection: MarketplaceConnection,
        orderId: string,
        items: any[],
        pedido: any,
    ): Promise<(StockEffect | null)[]> {
        const storeId = connection.store?.id;
        const efectos: (StockEffect | null)[] = [];
        for (const item of items) {
            const sku = item?.Sku;
            if (!sku) { efectos.push(null); continue; }

            // El producto de la tienda de esta cuenta; si es anterior a las
            // tiendas (sin tienda asignada), el del dueño.
            const product = await this.productRepository.findOne({
                where: storeId
                    ? [{ sku, store: { id: storeId } }, { sku, store: IsNull(), owner: { id: userId } }]
                    : [{ sku, owner: { id: userId } }],
            });
            if (!product) {
                console.warn(`[Sync] Venta Falabella ${orderId}: SKU ${sku} no está en el catálogo.`);
                efectos.push(null);
                continue;
            }

            const stockAntes = product.stock;
            product.stock = Math.max(0, stockAntes - 1);
            await this.productRepository.save(product);
            efectos.push({ productId: product.id, stockBefore: stockAntes, stockAfter: product.stock });

            await this.notifications.notify(userId, {
                type: 'sale',
                severity: 'success',
                title: `Venta en Falabella: ${product.name}`,
                body:
                    `Pedido ${(pedido as any).OrderNumber ?? orderId} por PEN ` +
                    `${Number(item.PaidPrice ?? item.ItemPrice ?? 0).toFixed(2)}. ` +
                    `Quedan ${product.stock} unidades de ${sku}.`,
                marketplace: 'falabella',
                meta: { orderId, productId: product.id, sku },
            });

            if (product.stock === 0) {
                await this.notifications.notify(userId, {
                    type: 'low-stock',
                    severity: 'error',
                    title: `Sin stock: ${product.name}`,
                    body: `${sku} se quedó en cero tras la venta en Falabella.`,
                    marketplace: 'falabella',
                    meta: { productId: product.id, sku, stock: 0 },
                });
            }

            // Propagar el nuevo stock a las demás cuentas donde esté publicado.
            const otros = await this.listingLinkRepository.find({
                where: { product: { id: product.id }, syncStatus: In(['published', 'paused']) },
                relations: { connection: true },
            });
            for (const enlace of otros) {
                if (!enlace.connection || enlace.connection.id === connection.id) continue;
                await this.syncQueue.add('inventory', {
                    productId: product.id,
                    userId,
                    marketplace: enlace.marketplace,
                    connectionId: enlace.connection.id,
                });
            }
        }
        return efectos;
    }

    // ─────────────────────────────────────────────────────────────
    // Webhooks (pull): a sale on Mercado Libre lowers local stock
    // ─────────────────────────────────────────────────────────────

    /**
     * Entry point for Mercado Libre notifications. We only react to order
     * topics; everything else is acknowledged and ignored. Processing is
     * deferred to the queue so ML gets its 200 within 500ms as required.
     */
    async handleMeliNotification(body: any): Promise<{ received: boolean }> {
        const topic = body?.topic || body?.type;
        if (topic === 'orders_v2' || topic === 'orders') {
            await this.syncQueue.add('meli-order', {
                resource: body.resource, // e.g. '/orders/2000003508419500'
                meliUserId: String(body.user_id),
            });
        }
        return { received: true };
    }

    /** Executed by the queue processor: applies a Mercado Libre sale to local stock. */
    async processMeliOrder(resource: string, meliUserId: string): Promise<void> {
        // La misma cuenta de Mercado Libre puede estar conectada en más de una
        // tienda; la venta se aplica en cada una cuyo catálogo tenga el ítem.
        const connections = await this.connectionRepository.find({
            where: { marketplace: 'mercadolibre', externalUserId: meliUserId, status: 'active' },
            select: { id: true },
        });
        if (!connections.length) {
            console.warn(`[Sync] Notificación de ML para un seller no conectado: ${meliUserId}`);
            return;
        }
        for (const { id } of connections) {
            await this.applyMeliOrder(resource, id);
        }
    }

    private async applyMeliOrder(resource: string, connectionId: string): Promise<void> {
        const connection = await this.getValidConnectionById(connectionId);
        const orderId = resource.split('/').pop() as string;
        const order = await this.meliApi.getOrder(connection.accessToken, orderId);
        await this.applyMeliOrderData(connection, order);
    }

    /**
     * Aplica una venta de Mercado Libre ya leída: la guarda, descuenta el stock
     * y propaga el nuevo stock a las demás cuentas. Devuelve true si era nueva.
     * Es idempotente: la misma venta nunca se aplica dos veces a la misma cuenta.
     */
    private async applyMeliOrderData(
        connection: MarketplaceConnection,
        order: any,
        options: { soloRegistro?: boolean } = {},
    ): Promise<boolean> {
        const userId = connection.owner.id;
        const orderId = String(order.id);

        // Solo las ventas confirmadas mueven el stock; pero una que ya teníamos y se canceló debe quedar cancelada.
        if (order.status !== 'paid') {
            await this.refrescarEstadoMeli(connection, order);
            await this.registrarCanceladaMeli(connection, order);
            return false;
        }

        // Idempotency: never apply the same order twice to the same account (webhooks can repeat)
        const dedupeKey = `meli:order-applied:${connection.id}:${orderId}`;
        const firstTime = await this.redis.set(dedupeKey, '1', 'EX', 60 * 60 * 24 * 30, 'NX');
        if (!firstTime) {
            // Ya aplicada: si se guardó antes de registrar sus detalles, se completan.
            await this.completeMeliOrderDetails(connection, order);
            await this.refrescarEstadoMeli(connection, order);
            return false;
        }

        // También en el historial: el envío trae el nombre real de quien compró
        // (la venta solo trae su usuario), el método, el seguimiento y la dirección.
        const shipment = await this.fetchMeliShipment(connection, order);
        const norm = normalizeMeliOrder(order, shipment);

        // Persist the sale — feeds the client sales report and orders panel
        let guardada: MarketplaceOrder | null = null;
        try {
            guardada = await this.orderRepository.save(this.orderRepository.create({
                marketplace: 'mercadolibre',
                externalId: String(orderId),
                owner: { id: userId } as any,
                store: connection.store ? ({ id: connection.store.id } as any) : null,
                connection: { id: connection.id } as any,
                totalAmount: Number(order.total_amount || 0),
                productsAmount: importeDeProductos(norm.lines, Number(order.total_amount || 0)),
                currency: resolverMoneda(order.currency_id, await this.monedaDeCuenta(connection.id)),
                itemsCount: (order.order_items || []).reduce((s: number, i: any) => s + Number(i?.quantity || 0), 0) || 1,
                items: norm.lines as any,
                orderNumber: norm.orderNumber,
                customerName: norm.customerName,
                shipByDate: norm.shipByDate,
                details: norm.details as any,
                status: order.status,
                ...norm.costs,
                saleState: estadoDeVentaMeli(order.status, shipment?.status, order),
                orderDate: order.date_closed ? new Date(order.date_closed) : (order.date_created ? new Date(order.date_created) : new Date()),
            }));
        } catch (error: any) {
            // UQ violation = ya registrada (carrera entre webhooks) — seguir sin romper
            console.warn(`[Sync] Orden ${orderId} no persistida: ${error?.message}`);
            // Si el fallo no es «ya existe», se libera la marca para reintentar en la próxima consulta.
            if (error?.code !== '23505') {
                await this.redis.del(dedupeKey);
                return false;
            }
        }
        // Historial: queda la constancia de la venta, sin tocar el stock ni avisar.
        if (guardada) await this.repartirEnvioDePaquete(guardada.id);
        // Una venta de antes de conectar la cuenta es historia: ni correo, ni aviso, ni stock.
        if (options.soloRegistro || ventaAnteriorALaConexion(connection, guardada?.orderDate)) return true;
        if (guardada) void this.saleAlerts.notificar(guardada, 'Mercado Libre');

        const efectos: Record<string, StockEffect> = {};

        for (const orderItem of order.order_items || []) {
            const externalId = orderItem?.item?.id;
            const quantity = Number(orderItem?.quantity || 0);
            if (!externalId || !quantity) continue;

            // Con variantes, el enlace es el de ESA variante; si no, el de la publicación.
            const variacion = orderItem?.item?.variation_id != null ? String(orderItem.item.variation_id) : null;
            let link = variacion
                ? await this.listingLinkRepository.findOne({
                    where: { marketplace: 'mercadolibre', externalId, variationId: variacion, connection: { id: connection.id } },
                    relations: { product: true },
                })
                : null;
            if (!link) {
                link = await this.listingLinkRepository.findOne({
                    where: { marketplace: 'mercadolibre', externalId, connection: { id: connection.id } },
                    relations: { product: true },
                });
            }
            if (!link) continue;

            const product = link.product;
            const stockAntes = product.stock;
            product.stock = Math.max(0, stockAntes - quantity);
            await this.productRepository.save(product);
            efectos[`${externalId}:${variacion ?? ''}`] = { productId: product.id, stockBefore: stockAntes, stockAfter: product.stock };
            console.log(`[Sync] Venta ML ${orderId}: ${quantity}x ${product.sku} → stock ${product.stock}`);

            await this.notifications.notify(userId, {
                type: 'sale',
                severity: 'success',
                title: `Venta en Mercado Libre: ${quantity} x ${product.name}`,
                body:
                    `Pedido ${orderId} por ${resolverMoneda(order.currency_id)} ${Number(order.total_amount || 0).toFixed(2)}. ` +
                    `Quedan ${product.stock} unidades de ${product.sku}.`,
                marketplace: 'mercadolibre',
                meta: { orderId, productId: product.id, sku: product.sku, quantity },
            });

            // Avisar cuando el stock se está acabando, mientras aún da tiempo
            // a reponer. Se avisa al cruzar el umbral y no por debajo, para
            // no repetir el mismo aviso en cada venta.
            if (product.stock > 0 && product.stock <= LOW_STOCK_THRESHOLD &&
                product.stock + quantity > LOW_STOCK_THRESHOLD) {
                await this.notifications.notify(userId, {
                    type: 'low-stock',
                    severity: 'warning',
                    title: `Se está agotando: ${product.name}`,
                    body: `Quedan ${product.stock} unidades de ${product.sku}. Repone antes de quedarte sin stock publicado.`,
                    marketplace: 'mercadolibre',
                    meta: { productId: product.id, sku: product.sku, stock: product.stock },
                });
            } else if (product.stock === 0) {
                await this.notifications.notify(userId, {
                    type: 'low-stock',
                    severity: 'error',
                    title: `Sin stock: ${product.name}`,
                    body: `${product.sku} se quedó en cero tras la última venta. La publicación dejará de vender.`,
                    marketplace: 'mercadolibre',
                    meta: { productId: product.id, sku: product.sku, stock: 0 },
                });
            }

            // Propagate the new stock to every OTHER account where it's published
            const otherLinks = await this.listingLinkRepository.find({
                where: { product: { id: product.id }, syncStatus: In(['published', 'paused']) },
                relations: { connection: true },
            });
            for (const other of otherLinks) {
                if (!other.connection || other.connection.id === connection.id) continue;
                await this.syncQueue.add('inventory', {
                    productId: product.id,
                    userId,
                    marketplace: other.marketplace,
                    connectionId: other.connection.id,
                });
            }
        }

        // Cada línea recuerda el stock de antes y de después de esta venta.
        if (guardada && Object.keys(efectos).length) {
            await this.orderRepository.update(guardada.id, {
                items: norm.lines.map(l => {
                    const e = efectos[`${l.channelItemId ?? ''}:${l.channelVariationId ?? ''}`] ?? efectos[`${l.channelItemId ?? ''}:`];
                    return e ? { ...l, ...e } : l;
                }) as any,
            });
        }
        return true;
    }

    /**
     * Una venta que se pagó y se canceló (el comprador se arrepintió, se reembolsó) antes de que la viéramos como pagada no quedaba
     * registrada, y el reporte de ventas no coincidía con el de Mercado Libre. Se guarda como cancelada, sin tocar el stock ni avisar.
     * Las que nunca se pagaron no se guardan: Mercado Libre tampoco las lista en su reporte.
     */
    private async registrarCanceladaMeli(connection: MarketplaceConnection, order: any): Promise<void> {
        if (!/cancel/i.test(String(order?.status ?? ''))) return;
        const seCobro = (Array.isArray(order.payments) ? order.payments : []).some((p: any) => ['approved', 'refunded', 'charged_back'].includes(String(p?.status ?? '')));
        if (!seCobro) return;
        const orderId = String(order.id);
        const existente = await this.orderRepository.findOne({ where: { marketplace: 'mercadolibre', externalId: orderId } });
        if (existente) return;
        try {
            const norm = normalizeMeliOrder(order, null);
            await this.orderRepository.save(this.orderRepository.create({
                marketplace: 'mercadolibre',
                externalId: orderId,
                owner: { id: connection.owner.id } as any,
                store: connection.store ? ({ id: connection.store.id } as any) : null,
                connection: { id: connection.id } as any,
                totalAmount: Number(order.total_amount || 0),
                productsAmount: importeDeProductos(norm.lines, Number(order.total_amount || 0)),
                currency: resolverMoneda(order.currency_id, await this.monedaDeCuenta(connection.id)),
                itemsCount: (order.order_items || []).reduce((s: number, i: any) => s + Number(i?.quantity || 0), 0) || 1,
                items: norm.lines as any,
                orderNumber: norm.orderNumber,
                customerName: norm.customerName,
                shipByDate: norm.shipByDate,
                details: norm.details as any,
                status: String(order.status).slice(0, 30),
                ...norm.costs,
                saleState: 'cancelado',
                orderDate: order.date_closed ? new Date(order.date_closed) : (order.date_created ? new Date(order.date_created) : new Date()),
            }));
        } catch (error: any) {
            // 23505 = ya registrada (carrera entre webhooks)
            if (error?.code !== '23505') console.warn(`[Sync] Venta cancelada ${orderId} de Mercado Libre no registrada: ${error?.message}`);
        }
    }

    /**
     * Los productos de un paquete de Mercado Libre viajan en un solo envío y cada venta trae el costo completo de ese envío.
     * Se reparte en partes iguales entre las ventas del mismo paquete (o, sin paquete, del mismo seguimiento), para que el costo no se cuente una vez por producto.
     * Parte del costo completo de la venta que se acaba de guardar, así que repetirlo da el mismo resultado.
     */
    private async repartirEnvioDePaquete(ventaId: string): Promise<void> {
        try {
            const venta = await this.orderRepository.findOne({ where: { id: ventaId }, relations: ['connection'] });
            const paquete = venta?.details?.packId;
            const seguimiento = venta?.details?.shipping?.trackingCode;
            if (!venta || venta.marketplace !== 'mercadolibre' || !venta.connection || !(paquete || seguimiento) || venta.shippingSellerCost == null) return;
            const completo = Number(venta.shippingSellerCost);
            const hermanas = await this.orderRepository.createQueryBuilder('o')
                .where('o.marketplace = :m', { m: 'mercadolibre' })
                .andWhere('o."connectionId" = :c', { c: venta.connection.id })
                .andWhere(paquete ? `o.details->>'packId' = :t` : `o.details->'shipping'->>'trackingCode' = :t`, { t: paquete || seguimiento })
                .andWhere('o."shippingSellerCost" IS NOT NULL')
                .orderBy('o."orderDate"', 'ASC').addOrderBy('o.id', 'ASC')
                .getMany();
            if (hermanas.length < 2) return;
            const parte = Math.floor((completo / hermanas.length) * 100) / 100;
            const primera = Math.round((completo - parte * (hermanas.length - 1)) * 100) / 100;
            for (const [i, h] of hermanas.entries()) {
                await this.orderRepository.update(h.id, { shippingSellerCost: i === 0 ? primera : parte });
            }
        } catch (error: any) {
            console.warn(`[Sync] Reparto del envío del paquete de la venta ${ventaId}: ${error?.message}`);
        }
    }

    /** Datos de envío de una venta de Mercado Libre. Si fallan, la venta se registra igual. */
    private async fetchMeliShipment(connection: MarketplaceConnection, order: any): Promise<any | null> {
        const id = order?.shipping?.id;
        if (!id) return null;
        try {
            return await this.meliApi.getShipment(connection.accessToken, String(id));
        } catch (error: any) {
            console.warn(`[Sync] Envío ${id} de la venta ${order?.id}: ${error?.message}`);
            return null;
        }
    }

    /**
     * Si el canal dice otro estado que el guardado, lo actualiza (también el del envío, que se ve en la ficha de la venta).
     * Devuelve true si cambió algo.
     */
    private async actualizarEstadoDePedido(
        orden: MarketplaceOrder,
        estadoDelCanal: string,
        opciones: { estado?: EstadoDeVenta; envio?: string | null } = {},
    ): Promise<boolean> {
        const texto = (estadoDelCanal ?? '').trim();
        if (!texto) return false;
        const estado = opciones.estado ?? estadoDeVenta(texto);
        const envio = opciones.envio === undefined ? texto : opciones.envio;
        const det: any = orden.details;
        const envioActual = det?.shipping?.status ?? null;
        if (orden.status === texto.slice(0, 30) && orden.saleState === estado && (!det || envioActual === envio)) return false;
        const estadoAntes = orden.saleState;
        await this.orderRepository.update(orden.id, {
            status: texto.slice(0, 30),
            saleState: estado,
            ...(det ? { details: { ...det, channelStatus: texto, shipping: { ...det.shipping, status: envio } } as any } : {}),
        });
        await this.reponerStockDeVenta(orden.id, estadoAntes, estado);
        return true;
    }

    /**
     * Una venta que ya había descontado stock se cancela o se devuelve (lo dice el canal): lo que no había salido vuelve al
     * stock al instante; lo que ya había salido queda «por reponer» hasta que alguien confirme que el producto llegó.
     * Se llama justo después de guardar el nuevo estado; repetirlo no repone dos veces. Un fallo aquí no frena la consulta.
     */
    async reponerStockDeVenta(ordenId: string, estadoAntes: EstadoDeVenta | null | undefined, estadoAhora: EstadoDeVenta | null | undefined): Promise<void> {
        try {
            const accion = accionDeReposicion(estadoAntes, estadoAhora);
            if (accion === 'ninguna') return;
            const orden = await this.orderRepository.findOne({ where: { id: ordenId }, relations: { owner: true, connection: true } });
            if (!orden || !Array.isArray(orden.items)) return;
            const lineas = orden.items as OrderLine[];
            if (!lineas.some(lineaPendienteDeResolver)) return;

            const nuevas: OrderLine[] = [];
            for (const l of lineas) {
                if (!lineaPendienteDeResolver(l)) { nuevas.push(l); continue; }
                if (accion === 'por_reponer') { nuevas.push({ ...l, porReponer: true }); continue; }
                // Una venta cancelada ANTES de salir: el canal de la venta ya devuelve esa unidad a su propia publicación. Synkro solo
                // actualiza su stock y avisa a los DEMÁS canales; mandarle al mismo canal el número de Synkro lo pisaría (y si el de
                // Synkro está desfasado, dejaría la publicación con un stock equivocado).
                const r = await this.devolverStockAlProducto(orden.owner?.id, l.productId!, Number(l.quantity) || 0, orden.connection?.id ?? '');
                nuevas.push(r ? { ...l, repuesto: true } : l);
                if (r) console.log(`[Sync] Venta ${orden.marketplace} ${orden.externalId} ${estadoAhora} sin haberse enviado: ${l.quantity}x ${l.sku} → stock ${r.despues}`);
            }
            await this.orderRepository.update(orden.id, { items: nuevas as any });
            if (accion === 'por_reponer') console.log(`[Sync] Venta ${orden.marketplace} ${orden.externalId} ${estadoAhora} después de enviarse: el stock queda por reponer hasta que el producto vuelva.`);
        } catch (error: any) {
            console.warn(`[Sync] No se pudo tratar el stock de la venta ${ordenId}: ${error?.message}`);
        }
    }

    /** Alguien confirma que el producto de una venta cancelada o devuelta ya volvió al almacén: se repone su stock. */
    async confirmarReposicionDeVenta(scope: { storeId: string }, ordenId: string): Promise<{ repuestas: number }> {
        const orden = await this.orderRepository.findOne({ where: { id: ordenId, store: { id: scope.storeId } }, relations: { owner: true } });
        if (!orden) throw new NotFoundException('No se encontró la venta.');
        const lineas = (Array.isArray(orden.items) ? orden.items : []) as OrderLine[];
        if (!lineas.some(lineaPorReponer)) throw new BadRequestException('Esta venta no tiene stock por reponer.');
        let repuestas = 0;
        const nuevas: OrderLine[] = [];
        for (const l of lineas) {
            if (!lineaPorReponer(l)) { nuevas.push(l); continue; }
            const r = await this.devolverStockAlProducto(orden.owner?.id, l.productId!, Number(l.quantity) || 0);
            if (r) { nuevas.push({ ...l, repuesto: true, porReponer: false }); repuestas++; } else nuevas.push(l);
        }
        await this.orderRepository.update(orden.id, { items: nuevas as any });
        return { repuestas };
    }

    /** Suma unidades al stock de un producto y lo manda a todas las cuentas donde está publicado. */
    private async devolverStockAlProducto(userId: string | undefined, productId: string, cantidad: number, exceptConnectionId = ''): Promise<{ antes: number; despues: number } | null> {
        if (!cantidad) return null;
        const producto = await this.productRepository.findOne({ where: { id: productId } });
        if (!producto) return null;
        const antes = producto.stock;
        producto.stock = antes + cantidad;
        await this.productRepository.save(producto);
        // Sin cuenta excluida (confirmación a mano de un producto que volvió al almacén) llega a todas las cuentas.
        if (userId) await this.propagateStock(userId, producto.id, exceptConnectionId);
        return { antes, despues: producto.stock };
    }

    /**
     * Estado de una venta de Mercado Libre que ya tenemos: la cancelación sale de la venta; si salió o llegó, lo dice el envío.
     * Una venta ya entregada, cancelada o devuelta no se vuelve a consultar. Si el envío no se puede leer, no se toca el estado.
     */
    private async refrescarEstadoMeli(connection: MarketplaceConnection, order: any): Promise<void> {
        const existente = await this.orderRepository.findOne({ where: { marketplace: 'mercadolibre', externalId: String(order.id) } });
        if (!existente) return;
        const cancelada = /cancel/i.test(String(order.status ?? ''));
        if (!cancelada && ESTADOS_FINALES.includes(existente.saleState)) return;
        const envio = cancelada ? null : await this.fetchMeliShipment(connection, order);
        if (!cancelada && order?.shipping?.id && !envio) return;
        const estado = estadoDeVentaMeli(order.status, envio?.status, order);
        // Con el envío ya leído, se aprovecha para completar el costo del envío si todavía no se sabía (sin otra consulta al canal).
        if (envio && existente.shippingType === 'sin_dato') {
            await this.orderRepository.update(existente.id, { ...costosMeli(order, envio) });
            await this.repartirEnvioDePaquete(existente.id);
        }
        const textoEnvio = envio ? [envio.status, envio.substatus ? `(${envio.substatus})` : null].filter(Boolean).join(' ') : (existente.details as any)?.shipping?.status ?? null;
        await this.actualizarEstadoDePedido(existente, String(order.status ?? existente.status), { estado, envio: textoEnvio });
    }

    /**
     * Ventas de Mercado Libre de hace más de la ventana de consulta que siguen sin entregarse: se vuelve a leer su estado,
     * porque salir, llegar o cancelarse ocurre días después de la venta. Pocas por pasada, para no saturar al canal.
     */
    private async refrescarAbiertasMeli(connection: MarketplaceConnection, antesDe: Date): Promise<number> {
        const abiertas = await this.orderRepository.find({
            where: {
                marketplace: 'mercadolibre',
                connection: { id: connection.id },
                saleState: In(['pendiente', 'enviado']),
                orderDate: Between(new Date(antesDe.getTime() - 45 * 24 * 3600_000), antesDe),
            },
            order: { orderDate: 'DESC' },
            take: 40,
        });
        let cambiadas = 0;
        for (const venta of abiertas) {
            try {
                const orden = await this.meliApi.getOrder(connection.accessToken, venta.externalId);
                const antes = venta.saleState;
                await this.refrescarEstadoMeli(connection, orden);
                const despues = await this.orderRepository.findOne({ where: { id: venta.id } });
                if (despues && despues.saleState !== antes) cambiadas++;
            } catch (error: any) {
                console.warn(`[Sync] Estado de la venta ${venta.externalId} de Mercado Libre: ${error?.message}`);
            }
        }
        return cambiadas;
    }

    /** Guarda el envío y el cupón de una venta de Mercado Libre ya registrada (para volver a leer las ventas antiguas). */
    private async completarCostosMeli(connection: MarketplaceConnection, order: any): Promise<void> {
        const existente = await this.orderRepository.findOne({ where: { marketplace: 'mercadolibre', externalId: String(order.id) } });
        if (!existente) return;
        const envio = await this.fetchMeliShipment(connection, order);
        // Si el envío no se pudo leer, no se pisa lo que ya había.
        if (order?.shipping?.id && !envio) return;
        await this.orderRepository.update(existente.id, { ...costosMeli(order, envio) });
        await this.repartirEnvioDePaquete(existente.id);
    }

    /**
     * Una sola vez: vuelve a leer las ventas de Mercado Libre de los últimos 90 días para guardar el número de paquete, registrar
     * las canceladas que no se habían guardado y corregir las que quedaron «pendiente» sin tener envío. No toca el stock.
     */
    private async repasarVentasMeliUnaVez(): Promise<void> {
        try {
            const primera = await this.redis.set('orders:meli-repaso:v2', '1', 'EX', 60 * 60 * 24 * 365, 'NX');
            if (!primera) return;
            const cuentas = await this.connectionRepository.find({ where: { marketplace: 'mercadolibre', status: 'active' }, relations: { owner: true, store: true } });
            for (const c of cuentas) {
                try {
                    const conexion = await this.getValidConnectionById(c.id);
                    const desde = new Date(Date.now() - 90 * 24 * 3600_000);
                    let revisadas = 0;
                    for (let offset = 0; ; offset += 50) {
                        const { results, total } = await this.meliApi.searchOrdersPage(conexion.accessToken, conexion.externalUserId, { from: desde, to: new Date(), offset });
                        if (!results.length) break;
                        for (const orden of results) {
                            try {
                                await this.repasarVentaMeli(conexion, orden);
                                revisadas++;
                            } catch (error: any) {
                                console.warn(`[Sync] Repaso de la venta ${orden?.id} de Mercado Libre: ${error?.message}`);
                            }
                        }
                        if (offset + results.length >= total) break;
                    }
                    console.log(`[Sync] Repaso de Mercado Libre (${c.externalNickname}): ${revisadas} ventas revisadas.`);
                } catch (error: any) {
                    console.warn(`[Sync] Repaso de Mercado Libre (${c.externalUserId}): ${error?.message}`);
                }
            }
        } catch (error: any) {
            console.warn(`[Sync] No se pudo repasar las ventas de Mercado Libre: ${error?.message}`);
        }
    }

    private async repasarVentaMeli(connection: MarketplaceConnection, order: any): Promise<void> {
        const existente = await this.orderRepository.findOne({ where: { marketplace: 'mercadolibre', externalId: String(order.id) } });
        if (!existente) {
            await this.registrarCanceladaMeli(connection, order);
            return;
        }
        const paquete = order?.pack_id != null ? String(order.pack_id) : null;
        const det = existente.details as any;
        if (det && paquete && det.packId !== paquete) {
            await this.orderRepository.update(existente.id, { details: { ...det, packId: paquete } as any });
        }
        // Vuelve a calcular el envío y el cupón con lo que dice el canal (y reparte el envío del paquete): corrige los que se guardaron mal.
        if (!/cancel/i.test(String(order.status ?? ''))) await this.completarCostosMeli(connection, order);
        if (existente.saleState === 'pendiente') await this.refrescarEstadoMeli(connection, order);
    }

    /**
     * Una sola vez: completa el envío y los cupones de las ventas de los últimos meses, que se guardaron antes de registrarlos.
     * Falabella: vuelve a leer sus pedidos; Mercado Libre: sus ventas y envíos. Solo actualiza datos de costos: no crea ventas
     * ni toca el stock.
     */
    private async completarCostosUnaVez(): Promise<void> {
        try {
            const primera = await this.redis.set('orders:shipping-costs-backfilled:v1', '1', 'EX', 60 * 60 * 24 * 365, 'NX');
            if (!primera) return;
            const cuentas = await this.connectionRepository.find({ where: [{ marketplace: 'falabella', status: 'active' }, { marketplace: 'mercadolibre', status: 'active' }], relations: { owner: true, store: true } });
            for (const c of cuentas) {
                try {
                    if (c.marketplace === 'falabella') {
                        const r = await this.processFalabellaOrders({ userId: c.owner.id, connectionId: c.id }, { desdeHoras: 24 * 45, soloActualizar: true, completarEnvios: 600 });
                        console.log(`[Sync] Envío de Falabella (${c.externalUserId}): ${r.revisados} pedidos revisados.`);
                    } else {
                        const conexion = await this.getValidConnectionById(c.id);
                        const ventas = await this.orderRepository.find({ where: { marketplace: 'mercadolibre', connection: { id: c.id }, orderDate: MoreThan(new Date(Date.now() - 120 * 24 * 3600_000)) }, take: 400, order: { orderDate: 'DESC' } });
                        let hechas = 0;
                        for (const v of ventas) {
                            try {
                                const orden = await this.meliApi.getOrder(conexion.accessToken, v.externalId);
                                await this.completarCostosMeli(conexion, orden);
                                hechas++;
                            } catch (error: any) {
                                console.warn(`[Sync] Envío de la venta ${v.externalId} de Mercado Libre: ${error?.message}`);
                            }
                        }
                        console.log(`[Sync] Envío de Mercado Libre (${c.externalNickname}): ${hechas} de ${ventas.length} ventas completadas.`);
                    }
                } catch (error: any) {
                    console.warn(`[Sync] Envío de ${c.marketplace} (${c.externalUserId}): ${error?.message}`);
                }
            }
        } catch (error: any) {
            console.warn(`[Sync] No se pudo completar el envío de las ventas: ${error?.message}`);
        }
    }

    /** Completa los detalles de una venta de Mercado Libre guardada antes de que existieran. */
    private async completeMeliOrderDetails(connection: MarketplaceConnection, order: any): Promise<void> {
        const existente = await this.orderRepository.findOne({
            where: { marketplace: 'mercadolibre', externalId: String(order.id) },
        });
        if (!existente) return;
        // Se completa si no tiene detalles, o si los tiene pero sin los datos de envío
        // (las ventas del historial importadas antes de traer el envío).
        const det: any = existente.details;
        const sinEnvio = !!det && !!order?.shipping?.id && !det.shipping?.method && !det.shipping?.status && !det.shipping?.address?.line;
        if (det && !sinEnvio) return;

        const norm = normalizeMeliOrder(order, await this.fetchMeliShipment(connection, order));
        await this.orderRepository.update(existente.id, {
            orderNumber: norm.orderNumber,
            customerName: norm.customerName,
            shipByDate: norm.shipByDate,
            details: norm.details as any,
            items: norm.lines as any,
            productsAmount: importeDeProductos(norm.lines, Number(existente.totalAmount)),
        });
    }


    // ─────────────────────────────────────────────────────────────
    // Ventas: ponerse al día sin depender de los avisos de los canales
    // ─────────────────────────────────────────────────────────────

    /** Ventana que se revisa en cada pasada: sobra para cubrir una caída de varias horas. */
    private static readonly ORDER_LOOKBACK_HOURS = 48;
    /** Tope de pedidos de Falabella que se leen en una pasada (varias páginas de 100). */
    private static readonly FALABELLA_ORDERS_MAX = 1000;

    /** Trae las ventas recientes de una cuenta de Mercado Libre y aplica las nuevas. */
    async pollMeliOrders(connectionId: string): Promise<{ nuevos: number; revisados: number }> {
        const connection = await this.getValidConnectionById(connectionId);
        const desde = new Date(Date.now() - SyncService.ORDER_LOOKBACK_HOURS * 3600_000);
        const ordenes = await this.meliApi.searchOrders(connection.accessToken, connection.externalUserId, desde);

        let nuevos = 0;
        for (const orden of ordenes) {
            if (await this.applyMeliOrderData(connection, orden)) nuevos++;
        }
        // Las ventas más viejas que la ventana también cambian de estado (enviada, entregada, cancelada).
        await this.refrescarAbiertasMeli(connection, desde).catch(e => console.warn(`[Sync] Estados de Mercado Libre: ${e?.message}`));
        if (ordenes.length) {
            const estados = [...new Set(ordenes.map((o: any) => o?.status))].join(',');
            console.log(`[Sync] Mercado Libre ${connection.externalNickname}: ${ordenes.length} ventas leídas (${estados}), ${nuevos} nuevas`);
        }
        return { nuevos, revisados: ordenes.length };
    }

    /** Ventas recientes de una cuenta, sea del canal que sea. */
    private async pollConnection(connection: MarketplaceConnection): Promise<{ nuevos: number; revisados: number }> {
        if (connection.marketplace === 'falabella') {
            const r = await this.processFalabellaOrders({ userId: connection.owner.id, connectionId: connection.id });
            return { nuevos: r.nuevos, revisados: r.revisados };
        }
        if (connection.marketplace === 'mercadolibre') {
            return this.pollMeliOrders(connection.id);
        }
        const canal = this.channelHandlers.get(connection.marketplace);
        if (canal) return canal.poll(await this.getValidConnectionById(connection.id));
        return { nuevos: 0, revisados: 0 };
    }

    private async pollConnections(connections: MarketplaceConnection[]) {
        const cuentas: { id: string; marketplace: string; nombre: string; nuevos: number; revisados: number; error?: string }[] = [];
        const avisos = new AvisoDeCuentaCaida(this.redis, (ownerId, aviso) => this.notifications.notify(ownerId, aviso));
        // Una a una: así no se lanzan decenas de consultas a la vez a los canales.
        for (const c of connections) {
            const nombre = c.label || c.externalNickname || c.externalUserId;
            const vigilada = c.owner?.id ? { id: c.id, marketplace: c.marketplace, canal: nombreCanal(c.marketplace), nombre, ownerId: c.owner.id } : null;
            try {
                const r = await this.pollConnection(c);
                cuentas.push({ id: c.id, marketplace: c.marketplace, nombre, ...r });
                if (vigilada) await avisos.funciono(vigilada);
            } catch (error: any) {
                // Una cuenta caída no debe impedir que se revisen las demás. Tras varias fallas seguidas se avisa a la persona.
                console.warn(`[Sync] Ventas de ${c.marketplace} (${nombre}): ${error?.message}`);
                if (vigilada) await avisos.fallo(vigilada, error?.message ?? 'Error desconocido');
                cuentas.push({ id: c.id, marketplace: c.marketplace, nombre, nuevos: 0, revisados: 0, error: error?.message ?? 'Error desconocido' });
            }
        }
        return { cuentas, totalNuevos: cuentas.reduce((s, c) => s + c.nuevos, 0) };
    }

    /** Pasada periódica: ventas recientes de TODAS las cuentas activas de ventas. */
    async pollAllOrders() {
        const cuentas = await this.connectionRepository.find({
            where: this.canalesDeVentas().map(marketplace => ({ marketplace, status: 'active' as const })),
            relations: { owner: true, store: true },
            order: { createdAt: 'ASC' },
        });
        return this.pollConnections(cuentas);
    }

    /** «Actualizar ventas ahora»: lo mismo, solo para las cuentas de una tienda. */
    async syncStoreOrders(storeId: string) {
        const cuentas = await this.connectionRepository.find({
            where: { store: { id: storeId }, status: 'active' },
            relations: { owner: true, store: true },
            order: { createdAt: 'ASC' },
        });
        return this.pollConnections(cuentas.filter(c => this.canalesDeVentas().includes(c.marketplace)));
    }

    /**
     * Una sola vez: pone al día el estado de las ventas de Falabella de los últimos 30 días, que se guardaron como «pendiente»
     * cuando los estados no se actualizaban. Solo corrige ventas que ya existen; no crea ninguna ni toca el stock.
     */
    private async corregirEstadosDeFalabellaUnaVez(): Promise<void> {
        try {
            const primera = await this.redis.set('orders:falabella-states-fixed:v1', '1', 'EX', 60 * 60 * 24 * 365, 'NX');
            if (!primera) return;
            const cuentas = await this.connectionRepository.find({ where: { marketplace: 'falabella', status: 'active' }, relations: { owner: true, store: true } });
            for (const c of cuentas) {
                try {
                    const r = await this.processFalabellaOrders({ userId: c.owner.id, connectionId: c.id }, { desdeHoras: 24 * 30, soloActualizar: true });
                    console.log(`[Sync] Estados de Falabella (${c.externalUserId}): ${r.revisados} pedidos revisados, ${r.actualizados} corregidos.`);
                } catch (error: any) {
                    console.warn(`[Sync] Estados de Falabella (${c.externalUserId}): ${error?.message}`);
                }
            }
        } catch (error: any) {
            console.warn(`[Sync] No se pudieron corregir los estados de Falabella: ${error?.message}`);
        }
    }

    /**
     * Programa la consulta periódica de ventas. Los canales pueden avisar por
     * webhook, pero eso depende de que alguien lo haya configurado y de que el
     * aviso llegue; esta pasada garantiza que ninguna venta se quede sin entrar.
     * ORDER_POLL_MINUTES=0 la desactiva.
     */
    async onModuleInit() {
        void this.asegurarAvisosDeFalabella();
        void this.corregirEstadosDeFalabellaUnaVez();
        void this.completarCostosUnaVez();
        void this.repasarVentasMeliUnaVez();
        // Cada día a las 00:10 de Lima (05:10 UTC): las promociones de Mercado Libre duran 14 días y hay que pasar a la siguiente.
        try {
            await this.syncQueue.upsertJobScheduler(
                'meli-descuentos',
                { pattern: '10 5 * * *' },
                { name: 'meli-descuentos', data: {}, opts: { removeOnComplete: true, removeOnFail: 20 } },
            );
        } catch (error: any) {
            console.warn(`[Sync] No se pudo programar el repaso diario de descuentos de Mercado Libre: ${error?.message}`);
        }
        const minutos = Number(process.env.ORDER_POLL_MINUTES ?? 5);
        if (!(minutos > 0)) return;
        try {
            await this.syncQueue.upsertJobScheduler(
                'poll-orders',
                { every: minutos * 60_000 },
                { name: 'poll-orders', data: {}, opts: { removeOnComplete: true, removeOnFail: 20 } },
            );
        } catch (error: any) {
            console.warn(`[Sync] No se pudo programar la consulta periódica de ventas: ${error?.message}`);
        }

        // Estado de las publicaciones en los canales (precio, stock, estado, foto).
        const minutosPublicaciones = Number(process.env.LISTING_SYNC_MINUTES ?? 30);
        if (!(minutosPublicaciones > 0)) return;
        try {
            await this.syncQueue.upsertJobScheduler(
                'sync-listings',
                { every: minutosPublicaciones * 60_000 },
                { name: 'sync-listings', data: {}, opts: { removeOnComplete: true, removeOnFail: 20 } },
            );
        } catch (error: any) {
            console.warn(`[Sync] No se pudo programar la revisión periódica de publicaciones: ${error?.message}`);
        }
    }

    // ─────────────────────────────────────────────────────────────
    // Mercado Libre: traer las publicaciones que ya existen
    // ─────────────────────────────────────────────────────────────

    /**
     * Trae todas las publicaciones de una cuenta de Mercado Libre y las enlaza
     * con el catálogo de la tienda por SKU. Una publicación con variantes da un
     * producto por cada variante (cada una con su SKU, stock y foto).
     *
     * Con `dryRun` no escribe nada: sirve para enseñar la previsualización
     * antes de crear productos nuevos. Las publicaciones sin SKU no se pueden
     * enlazar y se cuentan aparte para que se pueda corregir en Mercado Libre.
     */
    async importMeliListings(
        scope: SyncScope,
        connectionId: string | undefined,
        options: { dryRun?: boolean; generarSku?: boolean } = {},
    ) {
        const userId = scope.userId;
        // Por defecto, lo que no tiene SKU en Mercado Libre no se importa; con generarSku, Synkro le da uno propio (solo en Synkro).
        const filasOpciones = { generarSku: !!options.generarSku };
        const connection = await this.resolveConnection(scope.storeId, 'mercadolibre', connectionId);
        const { ids, incompleto } = await this.meliApi.listSellerItemIds(connection.accessToken, connection.externalUserId);
        const { items } = await this.meliApi.getItems(connection.accessToken, ids);

        let sumaNotas = 0;
        let conNota = 0;
        const resumen = {
            publicaciones: items.length,
            total: 0,
            yaEnCatalogo: 0,
            nuevas: 0,
            enlazadas: 0,
            enOtraTienda: 0,
            sinSku: 0,
            /** Qué publicaciones tienen algo sin SKU (para corregirlo en Mercado Libre) y cuántos SKU generó Synkro si se pidió. */
            sinSkuDetalle: [] as PublicacionSinSku[],
            skuGenerados: 0,
            /** Publicaciones repetidas (mismo SKU en la misma cuenta): no son variantes; solo se enlaza la principal. */
            duplicadas: 0,
            duplicados: [] as DuplicadoMeli[],
            incompleto,
            porEstado: {} as Record<string, number>,
            notaMedia: null as number | null,
            /** Marca y atributos que traen las publicaciones (se guardan como referencia y rellenan solo lo vacío); la descripción se pide aparte, solo al importar de verdad. */
            contenido: { conMarca: 0, conAtributos: 0, productosCompletados: 0 },
            ejemplos: [] as { sku: string; nombre: string; estado: string; nota: number | null; enCatalogo: boolean }[],
            /** Publicaciones con variaciones: cómo quedan agrupadas (Mercado Libre ya trae el eje y el valor de cada una). */
            variantes: {
                grupos: 0,
                variantes: 0,
                ejemplos: [] as { parentSku: string; nombre: string; ejes: { name: string; values: string[] }[]; variantes: number }[],
                sinResolver: [] as GrupoSinResolver[],
                aplicado: null as ResultadoDeAgrupar | null,
                /** Familias que ya estaban agrupadas en Synkro (a mano o antes): no se vuelven a proponer. */
                yaAgrupadas: 0,
                /** Segundo recurso: la IA propone los ejes de las familias que los atributos no resolvieron. */
                ia: { intentadas: 0, resueltas: 0, pendientes: 0 },
                /** Qué campos de familia o de variación traen las publicaciones (para decidir cómo agruparlas). */
                diagnostico: null as any,
            },
        };
        const vinculadosMeli = new Map<string, Product>();
        // La descripción de una publicación se pide una sola vez aunque tenga varias variantes (cada una es un producto). undefined = no se pudo leer.
        const descripcionesMeli = new Map<string, string | null | undefined>();

        // Dos publicaciones con el mismo SKU no son variantes: son la misma cosa publicada dos veces. Se enlaza la principal
        // (activa y con más ventas) y las demás se informan para que la persona decida.
        const detectadas = detectarDuplicados((items as any[]).flatMap(i => filasDeItemMeli(i, filasOpciones).rows));
        resumen.sinSkuDetalle = options.generarSku ? [] : publicacionesSinSku(items as any[]).slice(0, 200);
        resumen.duplicados = detectadas.duplicados.slice(0, 100);
        resumen.duplicadas = detectadas.secundarias.size;

        for (const item of items) {
            const { rows, sinSku } = filasDeItemMeli(item, filasOpciones);
            resumen.sinSku += sinSku;

            for (const fila of rows) {
                if (detectadas.secundarias.has(claveDeFilaMeli(fila))) continue;
                resumen.total++;
                if (fila.skuGenerado) resumen.skuGenerados++;
                resumen.porEstado[fila.status] = (resumen.porEstado[fila.status] ?? 0) + 1;
                if (fila.quality !== null) { sumaNotas += fila.quality; conNota++; }

                const encontrado = await this.findProductBySku(scope, fila.sku);
                if (encontrado.otraTienda) { resumen.enOtraTienda++; continue; }
                let product = encontrado.product;
                const estabaEnCatalogo = !!product;
                if (estabaEnCatalogo) resumen.yaEnCatalogo++; else resumen.nuevas++;

                if (resumen.ejemplos.length < 10) {
                    resumen.ejemplos.push({
                        sku: fila.sku,
                        nombre: fila.title.slice(0, 80),
                        estado: fila.status,
                        nota: fila.quality,
                        enCatalogo: estabaEnCatalogo,
                    });
                }
                const lo = resumenDeContenido(contenidoDeItemMeli(item));
                if (lo.marca) resumen.contenido.conMarca++;
                if (lo.atributos) resumen.contenido.conAtributos++;
                if (options.dryRun) continue;

                // Un producto que aún no existe se crea como borrador: es la
                // constancia de que la publicación existe, no algo listo para
                // publicar en otros canales.
                if (!product) {
                    product = await this.productRepository.save(this.productRepository.create({
                        sku: fila.sku,
                        name: (fila.variation ? `${fila.title} - ${fila.variation}` : fila.title).slice(0, 250),
                        description: '',
                        price: fila.regularPrice ?? undefined,
                        stock: fila.stock,
                        status: 'draft',
                        importedFrom: 'mercadolibre',
                        // La categoría de la publicación viene con ella: no hay que volver a elegirla.
                        ...(fila.categoryId ? { marketplaceIds: { mercadolibre_category_id: fila.categoryId } } : {}),
                        owner: { id: userId } as any,
                        store: { id: scope.storeId } as any,
                        images: fila.images.slice(0, 10).map(url => ({ url })) as any,
                    }));
                } else if (fila.categoryId && !(product.marketplaceIds as any)?.mercadolibre_category_id && !(product.aiAttributes as any)?.mercadolibre_category_id) {
                    // Un producto que ya estaba sin categoría la recibe de la publicación; una que ya tenía no se cambia.
                    product.marketplaceIds = { ...((product.marketplaceIds as any) || {}), mercadolibre_category_id: fila.categoryId };
                    product = await this.productRepository.save(product);
                }

                // Lo que la publicación ya tiene (descripción, marca, atributos) se guarda como referencia y rellena solo lo vacío.
                // La descripción se pide la primera vez, y solo si el producto no tiene una; si no se pudo leer, no se guarda nada
                // todavía para que la próxima importación lo reintente.
                const necesitaDescripcion = !(product.aiAttributes as any)?._importado?.mercadolibre && !String(product.aiDescription ?? '').trim();
                if (necesitaDescripcion && !descripcionesMeli.has(fila.externalId)) {
                    descripcionesMeli.set(fila.externalId, await this.meliApi.getItemDescription(connection.accessToken, fila.externalId).catch((error: any) => {
                        console.warn(`[Sync] No se pudo leer la descripción de ${fila.externalId}: ${error?.message}`);
                        return undefined;
                    }));
                }
                const descripcion = necesitaDescripcion ? descripcionesMeli.get(fila.externalId) : null;
                if (descripcion !== undefined && aplicarContenidoImportado(product, 'mercadolibre', contenidoDeItemMeli(item, descripcion))) {
                    product = await this.productRepository.save(product);
                    resumen.contenido.productosCompletados++;
                }

                await this.guardarEnlaceMeli(connection, product, fila);
                vinculadosMeli.set(fila.sku, product);
                resumen.enlazadas++;
            }
        }

        // Las publicaciones con variaciones se agrupan con el eje y el valor que Mercado Libre da a cada una.
        // Las duplicadas no cuentan para las familias ni para las variaciones: ya se informaron aparte.
        const itemsSinDuplicadas = (items as any[]).filter(i => !filasDeItemMeli(i, filasOpciones).rows.some(r => detectadas.secundarias.has(claveDeFilaMeli(r))));
        const planMeli = planearGruposDeMeli(itemsSinDuplicadas, filasOpciones);
        // Familias de Mercado Libre (publicaciones separadas que comparten family_id): se agrupan por sus atributos; lo que
        // no se pueda decidir pasa a la IA y, por último, a la revisión manual.
        const variacionPorCategoria = await this.atributosDeVariacionMeli(itemsSinDuplicadas);
        const familias = planearFamiliasDeMeli(itemsSinDuplicadas, variacionPorCategoria, filasOpciones);
        planMeli.grupos.push(...familias.grupos);
        planMeli.sinResolver.push(...familias.sinResolver);
        resumen.variantes.yaAgrupadas = await this.quitarYaAgrupadas(scope, planMeli);
        await this.completarConIA(familias.paraLaIA, planMeli, resumen.variantes.ia);
        {
            const claves = new Map<string, number>();
            const familias = new Map<string, { n: number; titulos: string[]; skus: string[] }>();
            for (const it of items as any[]) {
                for (const k of Object.keys(it ?? {})) if (/family|user_product|variation|catalog|parent/i.test(k) && it[k] !== null && it[k] !== undefined && it[k] !== '' && !(Array.isArray(it[k]) && !it[k].length)) claves.set(k, (claves.get(k) ?? 0) + 1);
                const fam = it?.family_id ?? it?.family_name ?? it?.user_product_id;
                if (fam) {
                    const f = familias.get(String(fam)) ?? { n: 0, titulos: [], skus: [] };
                    f.n++; if (f.titulos.length < 3) f.titulos.push(String(it.title ?? '').slice(0, 70));
                    const sku = it?.seller_custom_field ?? (it?.attributes ?? []).find((a: any) => a?.id === 'SELLER_SKU')?.value_name;
                    if (sku && f.skus.length < 4) f.skus.push(String(sku));
                    familias.set(String(fam), f);
                }
            }
            resumen.variantes.diagnostico = {
                publicaciones: (items as any[]).length,
                camposPresentes: Object.fromEntries(claves),
                familiasConVarias: [...familias.entries()].filter(([, f]) => f.n >= 2).length,
                muestraDeFamilias: [...familias.entries()].filter(([, f]) => f.n >= 2).slice(0, 5).map(([id, f]) => ({ id, ...f })),
                muestraDeCampos: (items as any[]).slice(0, 1).map((it) => Object.keys(it ?? {}).filter((k) => /family|user_product|catalog|parent|domain|tags/i.test(k))),
                // Publicaciones con variaciones propias: cuántas tienen, cuántas con SKU y con atributos que las distingan.
                conVariaciones: (items as any[]).filter((it) => Array.isArray(it?.variations) && it.variations.length).slice(0, 12).map((it) => ({
                    id: it.id, titulo: String(it.title ?? '').slice(0, 60), variaciones: it.variations.length,
                    conSku: it.variations.filter((v: any) => v?.seller_custom_field || (v?.attributes ?? []).some((a: any) => a?.id === 'SELLER_SKU')).length,
                    conCombinaciones: it.variations.filter((v: any) => Array.isArray(v?.attribute_combinations) && v.attribute_combinations.length).length,
                    muestra: it.variations[0] ? { sku: it.variations[0].seller_custom_field ?? null, atributos: (it.variations[0].attributes ?? []).map((a: any) => a?.id).slice(0, 6), combinaciones: (it.variations[0].attribute_combinations ?? []).map((a: any) => `${a?.name}=${a?.value_name}`) } : null,
                })),
                // Atributos de las publicaciones de las primeras familias: qué cambia entre ellas.
                atributosDeFamilias: [...familias.entries()].filter(([, f]) => f.n >= 2).slice(0, 3).map(([id]) => ({
                    id,
                    items: (items as any[]).filter((it) => String(it?.family_id ?? it?.family_name ?? it?.user_product_id) === id).slice(0, 4).map((it) => ({
                        id: it.id, familia: it.family_name ?? null,
                        atributos: Object.fromEntries((it.attributes ?? []).filter((a: any) => a?.value_name && String(a.value_name).length <= 50).slice(0, 25).map((a: any) => [a.id, a.value_name])),
                        imagenes: (it.pictures ?? []).length,
                    })),
                })),
            };
        }
        resumen.variantes.grupos = planMeli.grupos.length;
        resumen.variantes.variantes = planMeli.grupos.reduce((n, g) => n + g.variants.length, 0);
        resumen.variantes.sinResolver = planMeli.sinResolver;
        resumen.variantes.ejemplos = planMeli.grupos.slice(0, 8).map(g => ({ parentSku: g.parentSku, nombre: g.name, ejes: g.axes, variantes: g.variants.length }));
        if (!options.dryRun && this.variantImport && planMeli.grupos.length) {
            resumen.variantes.aplicado = await this.variantImport.aplicar(scope, planMeli.grupos, vinculadosMeli);
        }

        resumen.notaMedia = conNota > 0 ? Math.round(sumaNotas / conNota) : null;

        if (!options.dryRun && resumen.enlazadas > 0) {
            await this.notifications.notify(userId, {
                type: 'import',
                severity: incompleto || resumen.sinSku ? 'warning' : 'success',
                title: `Mercado Libre: ${resumen.enlazadas} publicaciones importadas`,
                body:
                    `${resumen.yaEnCatalogo} ya estaban en tu catálogo y ${resumen.nuevas} se crearon como borrador.` +
                    (resumen.sinSku ? ` ${resumen.sinSku} no tienen SKU y no se importaron: ponles un SKU en Mercado Libre o importa pidiendo que Synkro lo genere.` : '') +
                    (resumen.skuGenerados ? ` Synkro generó el SKU de ${resumen.skuGenerados}.` : '') +
                    (incompleto ? ' El catálogo es muy grande y quedaron publicaciones sin leer.' : ''),
                marketplace: 'mercadolibre',
                meta: { total: resumen.total, porEstado: resumen.porEstado, sinSku: resumen.sinSku },
                storeId: scope.storeId,
            });
        }
        return resumen;
    }

    /** Crea o actualiza el enlace de un producto con una publicación (o variante) de Mercado Libre. */
    private async guardarEnlaceMeli(
        connection: MarketplaceConnection,
        product: Product,
        fila: MeliListingRow,
    ): Promise<void> {
        let enlace = await this.listingLinkRepository.findOne({
            where: { product: { id: product.id }, connection: { id: connection.id } },
        });
        if (enlace?.syncStatus === 'removed') return; // la quitaron a propósito desde Synkro: no se vuelve a enlazar sola
        if (!enlace) {
            enlace = this.listingLinkRepository.create({
                marketplace: 'mercadolibre',
                product: { id: product.id } as any,
                connection: { id: connection.id } as any,
            });
        }
        this.aplicarFilaMeli(enlace, fila);
        await this.listingLinkRepository.save(enlace);
    }

    /** Cuántas publicaciones bloqueadas se detallan en cada repaso: el resto queda para el siguiente. */
    static readonly MAX_BLOQUEOS_POR_REPASO = 20;

    /** Añade a las publicaciones bloqueadas por qué lo están (estado, motivo que dé Mercado Libre y categoría actual). */
    private async explicarBloqueosMeli(accessToken: string, sellerId: string, enlaces: ListingLink[]): Promise<void> {
        const sinDetalle = enlaces.filter((e) => e.syncStatus === 'error' && e.lastError === BLOQUEO_MELI && e.externalId).slice(0, SyncService.MAX_BLOQUEOS_POR_REPASO);
        if (!sinDetalle.length) return;
        try {
            const { items } = await this.meliApi.getItems(accessToken, [...new Set(sinDetalle.map((e) => e.externalId))]);
            for (const enlace of sinDetalle) {
                const item: any = (items as any[]).find((i) => String(i?.id) === String(enlace.externalId));
                if (!item) continue;
                const infracciones = await this.meliApi.getInfractions(accessToken, sellerId, enlace.externalId).catch((error: any) => {
                    console.warn(`[Sync] Moderaciones de ${enlace.externalId} no disponibles: ${this.describeApiError(error)}`);
                    return null;
                });
                if (infracciones) console.log(`[Sync] Moderaciones de ${enlace.externalId}: ${JSON.stringify(infracciones).slice(0, 600)}`);
                const categoria = item.category_id ? await this.meliCategoryPath(String(item.category_id)) : null;
                enlace.lastError = explicarBloqueoMeli(item, infracciones, categoria);
                await this.listingLinkRepository.save(enlace);
            }
        } catch (error: any) {
            console.warn(`[Sync] No se pudo averiguar por qué Mercado Libre bloqueó publicaciones: ${error?.message}`);
        }
    }

    /** Copia a un enlace lo que Mercado Libre muestra hoy de la publicación. */
    private aplicarFilaMeli(enlace: ListingLink, fila: MeliListingRow): void {
        // Si el canal la muestra activa, alguien la reactivó directamente allí: deja de estar pausada por el usuario.
        if (fila.status === 'published') enlace.pausedByUser = false;
        enlace.externalId = fila.externalId;
        enlace.variationId = fila.variationId;
        enlace.permalink = fila.permalink ?? enlace.permalink ?? (null as any);
        enlace.syncStatus = fila.status;
        enlace.lastStockSynced = fila.stock;
        enlace.lastPriceSynced = fila.regularPrice as any;
        enlace.regularPrice = fila.regularPrice;
        // La promoción que Synkro le puso no aparece en el precio de la publicación: se toma de lo anotado (para el precio tachado).
        enlace.salePrice = (fila.salePrice ?? precioDeLaPromocionActiva(enlace.lastPromoSynced, hoyEnLima())) as any;
        enlace.imageUrl = fila.imageUrl;
        enlace.variation = fila.variation;
        enlace.qualityScore = fila.quality;
        enlace.lastSyncedAt = new Date();
        // El aviso de «no es candidata a descuentos» no se borra con la lectura: sigue a la vista hasta que se vuelva a intentar o se quite el descuento.
        enlace.lastError = fila.status === 'error'
            // Si ya se averiguó el detalle del bloqueo, la lectura del listado no lo borra.
            ? (String(enlace.lastError ?? '').startsWith(BLOQUEO_MELI) ? enlace.lastError : BLOQUEO_MELI)
            : esRechazo(enlace.lastPromoSynced) ? MENSAJE_DESCUENTO_RECHAZADO_MELI : (null as any);
    }

    // ─────────────────────────────────────────────────────────────
    // Publicaciones: mantenerlas al día sin que nadie pulse nada
    // ─────────────────────────────────────────────────────────────

    /**
     * Vuelve a leer en el canal lo que ya está enlazado y actualiza el estado,
     * los precios, el stock del canal y la foto de cada publicación. NO crea
     * productos ni toca el stock de Synkro: si el canal difiere, el tablero lo
     * muestra como desfase y se corrige desde la revisión.
     */
    async refreshMeliLinks(connectionId: string): Promise<{ revisadas: number; actualizadas: number; ausentes: number }> {
        const connection = await this.getValidConnectionById(connectionId);
        const enlaces = await this.listingLinkRepository.find({
            where: { connection: { id: connection.id }, marketplace: 'mercadolibre', syncStatus: Not('removed') },
            relations: { product: true },
        });
        const ids = [...new Set(enlaces.map(e => e.externalId).filter(Boolean))];
        if (!ids.length) return { revisadas: 0, actualizadas: 0, ausentes: 0 };

        const { items, notFound } = await this.meliApi.getItems(connection.accessToken, ids);
        const filas = new Map<string, MeliListingRow>();
        for (const item of items) {
            for (const f of filasDeItemMeli(item).rows) filas.set(`${f.externalId}:${f.variationId ?? ''}`, f);
        }

        let actualizadas = 0;
        let ausentes = 0;
        for (const enlace of enlaces) {
            const fila = filas.get(`${enlace.externalId}:${enlace.variationId ?? ''}`);
            if (fila) {
                this.aplicarFilaMeli(enlace, fila);
                await this.listingLinkRepository.save(enlace);
                actualizadas++;
            } else if (notFound.includes(enlace.externalId)) {
                // Mercado Libre ya no conoce la publicación: se marca para que no se intente actualizar.
                enlace.syncStatus = 'paused';
                enlace.lastError = 'La publicación ya no existe en Mercado Libre.';
                await this.listingLinkRepository.save(enlace);
                ausentes++;
            }
        }
        await this.explicarBloqueosMeli(connection.accessToken, connection.externalUserId, enlaces);
        return { revisadas: enlaces.length, actualizadas, ausentes };
    }

    /** Lo mismo para una cuenta de Falabella: lee el catálogo y actualiza lo enlazado por SKU. */
    async refreshFalabellaLinks(connectionId: string): Promise<{ revisadas: number; actualizadas: number; ausentes: number }> {
        const connection = await this.getValidConnectionById(connectionId);
        const enlaces = await this.listingLinkRepository.find({
            where: { connection: { id: connection.id }, marketplace: 'falabella', syncStatus: Not('removed') },
            relations: { product: true },
        });
        if (!enlaces.length) return { revisadas: 0, actualizadas: 0, ausentes: 0 };

        const { productos, incompleto } = await this.falabellaApi.getAllProducts(this.credentialsOf(connection));
        const porSku = new Map(productos.map(p => [String(p.SellerSku ?? '').trim(), p]));

        let actualizadas = 0;
        let ausentes = 0;
        const rechazadasPorQc: ListingLink[] = [];
        for (const enlace of enlaces) {
            const ficha = porSku.get(enlace.product.sku);
            if (!ficha) {
                // Solo se da por ausente si la lectura fue completa: una lectura cortada no prueba nada.
                if (!incompleto && enlace.syncStatus === 'published') {
                    enlace.syncStatus = 'paused';
                    enlace.lastError = 'La ficha ya no aparece en el Seller Center de Falabella.';
                    await this.listingLinkRepository.save(enlace);
                    ausentes++;
                }
                continue;
            }
            const unidad = unidadPrincipal(ficha);
            const { regular, descuento } = preciosDeUnidad(unidad);
            const imagenes = imagenesDeFicha(ficha);
            const estado = this.estadoDeFicha(ficha);

            // Pausada por el usuario (stock 0): la ficha sigue «activa» en Falabella pero para Synkro sigue pausada.
            enlace.syncStatus = enlace.pausedByUser && estado === 'published' ? 'paused' : estado;
            enlace.lastStockSynced = Number(unidad.Stock ?? 0) || 0;
            enlace.lastPriceSynced = regular as any;
            enlace.regularPrice = regular;
            enlace.salePrice = descuento;
            enlace.imageUrl = imagenes[0] ?? enlace.imageUrl;
            enlace.qualityScore = this.notaDeFicha(ficha);
            enlace.permalink = ficha.Url ?? enlace.permalink ?? (null as any);
            enlace.lastSyncedAt = new Date();
            enlace.lastError = estado === 'error' ? 'Falabella rechazó la ficha en su control de calidad.' : (null as any);
            await this.listingLinkRepository.save(enlace);
            if (estado === 'error') rechazadasPorQc.push(enlace);
            actualizadas++;
        }

        // Por qué la rechazó el control de calidad: así se sabe qué corregir en vez de adivinarlo.
        if (rechazadasPorQc.length) {
            const motivos = await this.falabellaApi
                .getQcStatus(this.credentialsOf(connection), rechazadasPorQc.map(e => e.product.sku))
                .catch((error: any) => { console.warn(`[Sync] No se pudo leer el motivo del rechazo: ${error?.message}`); return new Map<string, string>(); });
            for (const enlace of rechazadasPorQc) {
                const motivo = motivos.get(enlace.product.sku);
                if (motivo) {
                    enlace.lastError = `Falabella rechazó la ficha: ${motivo}`;
                    await this.listingLinkRepository.save(enlace);
                }
            }
        }
        return { revisadas: enlaces.length, actualizadas, ausentes };
    }

    private async refreshConnections(connections: MarketplaceConnection[]) {
        const cuentas: { id: string; marketplace: string; nombre: string; revisadas: number; actualizadas: number; ausentes: number; error?: string }[] = [];
        // Una a una: Falabella limita las lecturas seguidas y ML las cuenta por aplicación.
        for (const c of connections) {
            const nombre = c.label || c.externalNickname || c.externalUserId;
            try {
                const canal = this.channelHandlers.get(c.marketplace);
                const r = canal
                    ? await canal.refresh(await this.getValidConnectionById(c.id))
                    : c.marketplace === 'falabella'
                        ? await this.refreshFalabellaLinks(c.id)
                        : await this.refreshMeliLinks(c.id);
                cuentas.push({ id: c.id, marketplace: c.marketplace, nombre, ...r });
            } catch (error: any) {
                console.warn(`[Sync] Publicaciones de ${c.marketplace} (${nombre}): ${error?.message}`);
                cuentas.push({ id: c.id, marketplace: c.marketplace, nombre, revisadas: 0, actualizadas: 0, ausentes: 0, error: error?.message ?? 'Error desconocido' });
            }
        }
        return { cuentas };
    }

    /** Pasada periódica: el estado de las publicaciones de TODAS las cuentas de ventas. */
    async refreshAllListings() {
        const cuentas = await this.connectionRepository.find({
            where: this.canalesDeVentas().map(marketplace => ({ marketplace, status: 'active' as const })),
            relations: { owner: true, store: true },
            order: { createdAt: 'ASC' },
        });
        const resultado = await this.refreshConnections(cuentas);
        await this.conciliarCalidadFalabella(cuentas);
        // Con los datos recién leídos de los canales: avisar de lo que quedó distinto al de Synkro (nunca tumba la revisión).
        await this.conciliarInventario().catch((error: any) => console.warn(`[Sync] No se pudo conciliar el inventario: ${error?.message}`));
        return resultado;
    }

    /**
     * Conciliación: compara, con lo que la última revisión leyó de cada canal, el stock (y el precio de Ripley) contra Synkro y avisa
     * en la campana de la tienda. No corrige nada. Una diferencia se avisa si se ve en dos revisiones seguidas y no hay ya una
     * solicitud en Revisión para ella; el mismo aviso no se repite hasta que cambie la lista o pasen 24 h. Apagable con
     * CONCILIACION_AVISOS=false. Ver `conciliacion.ts`.
     */
    async conciliarInventario(): Promise<{ tiendas: number; avisos: number }> {
        if (process.env.CONCILIACION_AVISOS === 'false') return { tiendas: 0, avisos: 0 };
        const enlaces = await this.listingLinkRepository.find({
            where: { syncStatus: 'published', pausedByUser: false, connection: { status: 'active' } },
            relations: { product: true, connection: { store: { owner: true } } },
        });
        const enCamino = await this.changeRequests.enCamino();
        const precioRipley = process.env.RIPLEY_PUSH_ENABLED === 'true' && process.env.RIPLEY_PUSH_PRICE === 'true';

        const porTienda = new Map<string, { tienda: { id: string; owner?: { id: string } }; difs: Diferencia[] }>();
        for (const l of enlaces) {
            const conexion = l.connection;
            const tienda = conexion?.store;
            if (!conexion || !tienda || !l.product) continue;
            const difs = diferenciasDe(
                {
                    linkId: l.id,
                    productId: l.product.id,
                    sku: l.product.sku,
                    nombre: l.product.name,
                    marketplace: l.marketplace,
                    connectionId: conexion.id,
                    cuenta: conexion.externalNickname ?? null,
                    stockSynkro: l.product.stock,
                    stockCanal: l.lastStockSynced ?? null,
                    precioSynkro: l.product.price != null ? Number(l.product.price) : null,
                    precioCanal: l.regularPrice != null ? Number(l.regularPrice) : l.lastPriceSynced != null ? Number(l.lastPriceSynced) : null,
                    rebajaCanal: l.salePrice != null ? Number(l.salePrice) : null,
                    precioPropio: l.priceOverride != null ? Number(l.priceOverride) : null,
                },
                { precioRipley },
            ).filter((d) => !enCamino.has(`${d.productId}|${conexion.id}|${d.campo}`));
            const grupo = porTienda.get(tienda.id) ?? { tienda, difs: [] };
            grupo.difs.push(...difs);
            porTienda.set(tienda.id, grupo);
        }

        let avisos = 0;
        for (const [storeId, { tienda, difs }] of porTienda) {
            const clave = `conciliacion:${storeId}`;
            let guardado: { pasadas?: Record<string, number>; firmaAvisada?: string; avisadoEn?: number } = {};
            try { guardado = JSON.parse((await this.redis.get(clave)) ?? '{}') ?? {}; } catch { guardado = {}; }

            const { estado, persistentes } = contarPasadas(guardado.pasadas, difs);
            const firma = firmaDe(persistentes);
            const ahora = Date.now();
            let { firmaAvisada, avisadoEn } = guardado;
            if (debeAvisar({ firma, firmaAvisada, avisadoEn, ahora }) && tienda.owner?.id) {
                const r = resumenDeAviso(persistentes, nombreCanal);
                const canales = [...new Set(persistentes.map((d) => d.marketplace))];
                await this.notifications.notify(tienda.owner.id, {
                    type: 'reconciliation',
                    severity: r.severity,
                    title: r.title,
                    body: r.body,
                    storeId,
                    marketplace: canales.length === 1 ? canales[0] : undefined,
                    meta: { total: persistentes.length, items: r.items },
                });
                firmaAvisada = firma;
                avisadoEn = ahora;
                avisos++;
            }
            if (!Object.keys(estado).length && !firmaAvisada) {
                await this.redis.del(clave);
            } else {
                // Si ya no hay diferencias persistentes se olvida el último aviso: si vuelven, se avisa de nuevo.
                const guardar = { pasadas: estado, firmaAvisada: firma ? firmaAvisada : '', avisadoEn: firma ? avisadoEn : 0 };
                await this.redis.set(clave, JSON.stringify(guardar), 'EX', 7 * 24 * 3600);
            }
        }
        return { tiendas: porTienda.size, avisos };
    }

    /**
     * Las fichas de Falabella que siguen «en proceso» se ponen al día con su estado de calidad real: si ya fueron
     * aprobadas pasan a publicadas, y si fueron rechazadas muestran el motivo. Cubre avisos que no llegaron.
     */
    private async conciliarCalidadFalabella(cuentas: MarketplaceConnection[]) {
        for (const c of cuentas.filter(x => x.marketplace === 'falabella')) {
            try {
                await this.refreshFalabellaQc(c.id);
            } catch (error: any) {
                console.warn(`[Sync] No se pudo revisar la calidad de las fichas de Falabella (${c.externalUserId}): ${error?.message}`);
            }
            // Que la ficha tenga sus fotos no depende de que Falabella la rechace: se comprueba y, si faltan, se reenvían solas.
            try {
                await this.verificarFotosDeFalabella(c.id);
            } catch (error: any) {
                console.warn(`[Sync] No se pudieron comprobar las fotos de las fichas de Falabella (${c.externalUserId}): ${error?.message}`);
            }
        }
    }

    /**
     * Las fichas que Synkro creó en Falabella en las últimas 72 horas: con lo que Falabella dice tener de cada una se comprueba que ya
     * tengan sus fotos. A las que no las tienen se les reenvían solas (30 min entre reenvíos por producto, hasta 5 veces y con pausa
     * entre peticiones de la cuenta). Así nadie tiene que fijarse en «Imágenes: Pendiente» del Seller Center ni pulsar nada.
     */
    async verificarFotosDeFalabella(connectionId: string): Promise<{ revisadas: number; reenviadas: number }> {
        const ahora = Date.now();
        const enlaces = await this.listingLinkRepository.find({
            where: { connection: { id: connectionId }, marketplace: 'falabella', syncStatus: In(['pending', 'published']), createdAt: MoreThan(new Date(ahora - 72 * 3_600_000)) },
            relations: { product: true, connection: { owner: true } },
            order: { createdAt: 'DESC' },
            take: 100,
        });
        // Falabella necesita unos minutos para descargar las fotos; las ya comprobadas no se vuelven a mirar.
        const candidatas = enlaces.filter(e =>
            ahora - new Date(e.createdAt).getTime() > 10 * 60_000
            && (e.product?.images ?? []).some(i => i?.url)
            && !(e.product?.aiAttributes as any)?._fotosVerificadas);
        if (!candidatas.length) return { revisadas: 0, reenviadas: 0 };

        const conexion = await this.getValidConnectionById(connectionId);
        const credenciales = this.credentialsOf(conexion);
        const fichas = await this.falabellaApi.getProductsBySku(credenciales, candidatas.map(e => e.product.sku));
        const porSku = new Map(fichas.map(f => [String(f.SellerSku ?? '').trim().toLowerCase(), f]));

        const paraReenviar: { enlace: ListingLink; userId: string }[] = [];
        let revisadas = 0;
        for (const enlace of candidatas) {
            const ficha = porSku.get(enlace.product.sku.trim().toLowerCase());
            if (!ficha) continue; // la ficha todavía no existe en Falabella
            revisadas++;
            const atributos: Record<string, any> = { ...((enlace.product.aiAttributes as any) || {}) };
            if (imagenesDeFicha(ficha).length > 0) {
                atributos._fotosVerificadas = true;
                await this.productRepository.update(enlace.product.id, { aiAttributes: atributos } as any);
                continue;
            }
            const decision = decidirAutoReenvio(atributos._fotosReenvio);
            if (decision.accion === 'rendirse') {
                if (enlace.syncStatus !== 'error') {
                    enlace.syncStatus = 'error';
                    enlace.lastError = `Falabella sigue sin las fotos: ${decision.motivo}`.slice(0, 500);
                    await this.listingLinkRepository.save(enlace);
                }
                continue;
            }
            const userId = enlace.connection?.owner?.id;
            if (decision.accion === 'reenviar' && userId) paraReenviar.push({ enlace, userId });
        }

        // Un solo envío por tanda (Falabella limita las llamadas de toda la cuenta).
        if (!paraReenviar.length || segundosParaOtraPeticion(this.ultimoReenvioDeFotos.get(connectionId)) > 0) return { revisadas, reenviadas: 0 };
        const lote = paraReenviar.slice(0, 100);
        await this.enviarImagenesAFalabella(connectionId, credenciales, lote[0].userId, lote.map(l => l.enlace.product));
        this.ultimoReenvioDeFotos.set(connectionId, Date.now());
        for (const { enlace } of lote) {
            const atributos: Record<string, any> = { ...((enlace.product.aiAttributes as any) || {}) };
            atributos._fotosReenvio = anotarReenvio(atributos._fotosReenvio);
            await this.productRepository.update(enlace.product.id, { aiAttributes: atributos } as any);
        }
        console.log(`[Sync] Falabella: se reenviaron las fotos de ${lote.length} ficha(s) que no las tenían.`);
        return { revisadas, reenviadas: lote.length };
    }

    /** «Actualizar publicaciones ahora»: lo mismo, solo para las cuentas de una tienda. */
    async refreshStoreListings(storeId: string) {
        const cuentas = await this.connectionRepository.find({
            where: { store: { id: storeId }, status: 'active' },
            relations: { owner: true, store: true },
            order: { createdAt: 'ASC' },
        });
        const deVentas = cuentas.filter(c => this.canalesDeVentas().includes(c.marketplace));
        const resultado = await this.refreshConnections(deVentas);
        await this.conciliarCalidadFalabella(deVentas);
        return resultado;
    }

    // ─────────────────────────────────────────────────────────────
    // Ventas: historial
    // ─────────────────────────────────────────────────────────────

    /** Tope de ventas que se leen por cuenta en una importación de historial. */
    private static readonly HISTORY_MAX_ORDERS = 600;

    /**
     * Importa el historial de ventas de las cuentas de una tienda: deja la
     * constancia de cada venta (cliente, productos, importes) pero NO toca el
     * stock ni avisa, porque esas ventas ya ocurrieron y el stock actual ya las
     * refleja. Las últimas 48 horas las trae la consulta normal, que sí
     * descuenta el stock, así que el historial llega hasta ahí.
     */
    async importOrderHistory(scope: SyncScope, days: number, connectionId?: string) {
        const dias = Math.min(Math.max(Math.trunc(days) || 90, 1), 365);
        const hasta = new Date(Date.now() - SyncService.ORDER_LOOKBACK_HOURS * 3600_000);
        const desde = new Date(Date.now() - dias * 24 * 3600_000);

        const deLaTienda = await this.connectionRepository.find({
            where: { store: { id: scope.storeId }, status: 'active' },
            relations: { owner: true, store: true },
            order: { createdAt: 'ASC' },
        });
        let cuentas = deLaTienda.filter(c => this.canalesDeVentas().includes(c.marketplace));
        if (connectionId) {
            cuentas = cuentas.filter(c => c.id === connectionId);
            if (!cuentas.length) throw new NotFoundException('Esa cuenta no pertenece a esta tienda o no vende por ventas.');
        }

        const resultado: { id: string; marketplace: string; nombre: string; registradas: number; yaRegistradas: number; incompleto: boolean; error?: string }[] = [];
        for (const c of cuentas) {
            const nombre = c.label || c.externalNickname || c.externalUserId;
            try {
                const conRelaciones = await this.getValidConnectionById(c.id); // renueva el token si venció
                const canal = this.channelHandlers.get(c.marketplace);
                const r = canal
                    ? await canal.history(conRelaciones, desde, hasta)
                    : c.marketplace === 'falabella'
                        ? await this.historialFalabella(conRelaciones, desde, hasta)
                        : await this.historialMeli(conRelaciones, desde, hasta);
                resultado.push({ id: c.id, marketplace: c.marketplace, nombre, ...r });
            } catch (error: any) {
                console.warn(`[Sync] Historial de ${c.marketplace} (${nombre}): ${error?.message}`);
                resultado.push({ id: c.id, marketplace: c.marketplace, nombre, registradas: 0, yaRegistradas: 0, incompleto: false, error: error?.message ?? 'Error desconocido' });
            }
        }
        return {
            dias,
            cuentas: resultado,
            totalRegistradas: resultado.reduce((s, c) => s + c.registradas, 0),
        };
    }

    private async historialFalabella(connection: MarketplaceConnection, desde: Date, hasta: Date) {
        const credentials = this.credentialsOf(connection);
        let registradas = 0;
        let yaRegistradas = 0;
        let leidas = 0;
        let incompleto = false;

        for (let offset = 0; ; offset += 100) {
            const pedidos = await this.falabellaApi.getOrders(credentials, { createdAfter: desde, createdBefore: hasta, limit: 100, offset });
            if (!pedidos.length) break;
            leidas += pedidos.length;
            const r = await this.registrarPedidosFalabella(connection.owner.id, connection, pedidos, true);
            registradas += r.nuevos;
            yaRegistradas += r.repetidos;
            if (pedidos.length < 100) break;
            if (leidas >= SyncService.HISTORY_MAX_ORDERS) { incompleto = true; break; }
        }
        return { registradas, yaRegistradas, incompleto };
    }

    private async historialMeli(connection: MarketplaceConnection, desde: Date, hasta: Date) {
        let registradas = 0;
        let yaRegistradas = 0;
        let incompleto = false;

        for (let offset = 0; ; offset += 50) {
            const { results, total } = await this.meliApi.searchOrdersPage(connection.accessToken, connection.externalUserId, { from: desde, to: hasta, offset });
            if (!results.length) break;
            // De 5 en 5: cada venta consulta su envío y así no se tarda minutos.
            for (let i = 0; i < results.length; i += 5) {
                const lote = await Promise.all(
                    results.slice(i, i + 5).map(orden => this.applyMeliOrderData(connection, orden, { soloRegistro: true })),
                );
                for (const nueva of lote) { if (nueva) registradas++; else yaRegistradas++; }
            }
            if (offset + results.length >= total) break;
            if (offset + results.length >= SyncService.HISTORY_MAX_ORDERS) { incompleto = true; break; }
        }
        return { registradas, yaRegistradas, incompleto };
    }

    // ─────────────────────────────────────────────────────────────
    // Status
    // ─────────────────────────────────────────────────────────────

    /** All the user's listings across marketplaces, for the Marketplaces UI. */
    async getAllListings(storeId: string) {
        const links = await this.listingLinkRepository.find({
            where: { connection: { store: { id: storeId } } },
            relations: { product: { group: true }, connection: true },
            order: { updatedAt: 'DESC' },
        });

        return links.map(l => ({
            // La moneda depende de la cuenta: la misma tienda puede vender en
            // soles en Mercado Libre y en pesos en una cuenta de Falabella Colombia.
            currency: l.connection?.currency ?? monedaPorDefecto(),
            id: l.id,
            productId: l.product.id,
            productName: l.product.name,
            // Variantes de un producto de Synkro: el tablero las junta bajo el grupo en vez de mostrarlas sueltas.
            groupId: l.product.group?.id ?? null,
            groupName: l.product.group?.name ?? null,
            groupCode: l.product.group?.parentSku ?? null,
            variantValues: l.product.variantValues ?? null,
            sku: l.product.sku,
            stock: l.product.stock,
            price: l.product.price,
            marketplace: l.marketplace,
            connectionId: l.connection?.id ?? null,
            accountLabel: l.connection?.label || l.connection?.externalNickname || null,
            externalId: l.externalId,
            permalink: l.permalink,
            publicLinks: l.publicLinks ?? null,
            syncStatus: l.syncStatus,
            pausedByUser: l.pausedByUser,
            lastStockSynced: l.lastStockSynced,
            lastPriceSynced: l.lastPriceSynced,
            regularPrice: l.regularPrice,
            salePrice: l.salePrice,
            imageUrl: l.imageUrl,
            variation: l.variation,
            parentSku: l.parentSku,
            webPrice: l.product.webPrice,
            promo: { price: l.product.salePrice, start: l.product.saleStartDate, end: l.product.saleEndDate },
            // Lo fijado solo para esta cuenta (manda sobre el descuento general): la pantalla de descuentos lo muestra y permite quitarlo.
            ownPromo: l.salePriceOverride != null ? { price: l.salePriceOverride, start: l.saleStartOverride, end: l.saleEndOverride } : null,
            ownPrice: l.priceOverride ?? null,
            lastSyncedAt: l.lastSyncedAt,
            lastError: l.lastError,
        }));
    }

    /**
     * Fija el precio con descuento de la tienda web. No pasa por la cola de
     * revisión ni toca ningún marketplace: es un dato solo de la web propia,
     * que se enviará a WooCommerce cuando esa conexión exista.
     */
    async setWebPrice(scope: SyncScope, productId: string, webPrice: number | null) {
        const product = await this.findScopedProduct(scope, productId);
        product.webPrice = webPrice;
        await this.productRepository.save(product);
        return { productId, webPrice, message: webPrice === null ? 'Precio web quitado.' : 'Precio web guardado.' };
    }

    /**
     * Fija el precio con descuento y sus fechas, y los manda a Falabella. Sin precio (null) se borran de Synkro:
     * quitar una promoción ya enviada se hace en el Seller Center. Con el modo revisión espera aprobación (una solicitud por cuenta de
     * Falabella donde esté publicado); aprobarla lo guarda en el producto y lo manda.
     */
    async setPromo(
        scope: SyncScope,
        productId: string,
        dto: { salePrice: number | null; saleStartDate?: string | null; saleEndDate?: string | null },
        /** Pide aprobación aunque la tienda tenga el modo revisión apagado (lo que pide un asistente). */
        opciones: { siempreRevision?: boolean } = {},
    ): Promise<{ productId: string; message: string; pending?: number }> {
        const product = await this.findScopedProduct(scope, productId);

        // Con el modo revisión, el descuento general espera aprobación (una solicitud por cuenta de Falabella donde está publicado).
        // Sin cuentas publicadas no hay nada que mandar, y se guarda directo como siempre.
        const quitarGeneral = dto.salePrice === null || dto.salePrice === undefined;
        // Con el modo revisión, cada cuenta de Falabella, Mercado Libre y WooCommerce pide su propia aprobación: nada sale a un canal sin ella.
        const cuentasConRevision = await this.listingLinkRepository.find({
            where: { product: { id: productId }, marketplace: In(['falabella', 'mercadolibre', 'woocommerce']), syncStatus: In(['published', 'paused']), connection: { store: { id: scope.storeId } } },
            relations: { connection: true },
        });
        const tieneRipley = (await this.listingLinkRepository.count({ where: { product: { id: productId }, marketplace: 'ripley', syncStatus: In(['published', 'paused']), connection: { store: { id: scope.storeId } } } })) > 0;
        if ((cuentasConRevision.length || tieneRipley) && (opciones.siempreRevision || await this.changeRequests.isReviewMode(scope.storeId))) {
            const inicio = quitarGeneral ? null : fechaDeFalabella(dto.saleStartDate);
            const fin = quitarGeneral ? null : fechaDeFalabella(dto.saleEndDate);
            if (!quitarGeneral) {
                if (dto.saleStartDate && !inicio) throw new BadRequestException('La fecha de inicio no es válida (usa AAAA-MM-DD).');
                if (dto.saleEndDate && !fin) throw new BadRequestException('La fecha de fin no es válida (usa AAAA-MM-DD).');
                if (inicio && fin && fin < inicio) throw new BadRequestException('La fecha de fin no puede ser anterior a la de inicio.');
                if (!(Number(dto.salePrice) > 0) || !(Number(dto.salePrice) < Number(product.price))) {
                    throw new BadRequestException(`El precio con descuento debe ser mayor que 0 y menor que el precio regular (${Number(product.price).toFixed(2)}).`);
                }
            }
            // Sin marca «general»: lo aprobado queda solo en la publicación de esa cuenta y no se filtra a los demás canales.
            // Poner un descuento queda solo en la cuenta aprobada; quitarlo es del descuento general (también limpia el del producto).
            const nuevo = quitarGeneral
                ? conMarcaGeneral(valorDeDescuento({ precio: null }))
                : valorDeDescuento({ precio: Number(dto.salePrice), desde: inicio, hasta: fin });
            for (const enlace of cuentasConRevision) {
                if (!enlace.connection) continue;
                await this.changeRequests.createPromoRequest(scope, product, {
                    marketplace: enlace.marketplace,
                    connectionId: enlace.connection.id,
                    previous: enlace.salePriceOverride != null ? String(Number(enlace.salePriceOverride)) : (enlace.salePrice != null ? String(Number(enlace.salePrice)) : ''),
                    next: nuevo,
                });
            }
            // Ripley también pide su aprobación por oferta, con sus mismas condiciones (envío habilitado y bajo su precio de lista).
            const ripley = await this.enviarDescuentoGeneralARipley(scope, product, quitarGeneral ? { precio: null } : { precio: Number(dto.salePrice), desde: inicio, hasta: fin }, true);
            const solicitudes = cuentasConRevision.length + ripley.enviados;
            const aviso = ripley.avisos.length ? ' ' + ripley.avisos.join(' ') : '';
            return {
                productId,
                pending: solicitudes,
                message: (quitarGeneral
                    ? `Quitar el descuento quedó en revisión (${solicitudes} solicitud(es), una por cuenta): apruébalo en el Tablero (o en Revisión).`
                    : `Descuento ${Number(dto.salePrice)} en revisión (${solicitudes} solicitud(es), una por cuenta de Falabella, Mercado Libre, WooCommerce o Ripley): apruébalas en el Tablero (o en Revisión) para mandarlo a cada canal.`) + aviso,
            };
        }

        if (dto.salePrice === null || dto.salePrice === undefined) {
            product.salePrice = null;
            product.saleStartDate = null;
            product.saleEndDate = null;
            await this.productRepository.save(product);
            // Mercado Libre y WooCommerce sí quitan su oferta desde Synkro; Falabella no lo permite por esta vía.
            const aQuitar = await this.listingLinkRepository.find({
                where: { product: { id: productId }, marketplace: In(['mercadolibre', 'woocommerce']), syncStatus: In(['published', 'paused']), connection: { store: { id: scope.storeId } } },
                relations: { connection: true },
            });
            for (const enlace of aQuitar) {
                if (enlace.connection) await this.syncQueue.add('inventory', { productId, userId: scope.userId, marketplace: enlace.marketplace, connectionId: enlace.connection.id });
            }
            const ripley = await this.enviarDescuentoGeneralARipley(scope, product, { precio: null });
            const quitadoEn = [...(aQuitar.length ? ['Mercado Libre', 'WooCommerce'] : []), ...(ripley.enviados ? ['Ripley'] : [])];
            return {
                productId,
                message: 'Descuento quitado de Synkro' + (quitadoEn.length ? `, ${quitadoEn.join(' y ')}.` : '.')
                    + ' Si ya estaba en Falabella, quítalo también desde el Seller Center.' + (ripley.avisos.length ? ' ' + ripley.avisos.join(' ') : ''),
            };
        }
        const inicio = fechaDeFalabella(dto.saleStartDate);
        const fin = fechaDeFalabella(dto.saleEndDate);
        if (dto.saleStartDate && !inicio) throw new BadRequestException('La fecha de inicio no es válida (usa AAAA-MM-DD).');
        if (dto.saleEndDate && !fin) throw new BadRequestException('La fecha de fin no es válida (usa AAAA-MM-DD).');
        if (inicio && fin && fin < inicio) throw new BadRequestException('La fecha de fin no puede ser anterior a la de inicio.');
        if (!(Number(dto.salePrice) > 0) || !(Number(dto.salePrice) < Number(product.price))) {
            throw new BadRequestException(`El precio con descuento debe ser mayor que 0 y menor que el precio regular (${Number(product.price).toFixed(2)}).`);
        }
        product.salePrice = dto.salePrice;
        product.saleStartDate = inicio;
        product.saleEndDate = fin;
        await this.productRepository.save(product);

        // El descuento general va a todos los canales donde está publicado (Ripley tiene su propio flujo de descuentos).
        const enlaces = await this.listingLinkRepository.find({
            where: { product: { id: productId }, marketplace: In(['falabella', 'mercadolibre', 'woocommerce']), syncStatus: In(['published', 'paused']), connection: { store: { id: scope.storeId } } },
            relations: { connection: true },
        });
        for (const enlace of enlaces) {
            if (!enlace.connection) continue;
            await this.syncQueue.add('inventory', { productId, userId: scope.userId, marketplace: enlace.marketplace, connectionId: enlace.connection.id });
        }
        const canales = [...new Set(enlaces.map(e => ({ falabella: 'Falabella', mercadolibre: 'Mercado Libre', woocommerce: 'WooCommerce' } as Record<string, string>)[e.marketplace]))];
        const ripley = await this.enviarDescuentoGeneralARipley(scope, product, { precio: Number(dto.salePrice), desde: inicio, hasta: fin });
        if (ripley.enviados) canales.push('Ripley');
        const aviso = ripley.avisos.length ? ' ' + ripley.avisos.join(' ') : '';
        return {
            productId,
            message: (canales.length
                ? `Descuento guardado y enviado a ${canales.join(', ')}. Puede tardar unos minutos en verse.`
                : 'Descuento guardado. Se enviará a cada canal cuando el producto esté publicado allí.') + aviso,
        };
    }

    /**
     * Manda (o quita) el descuento general en las ofertas de Ripley del producto. Ripley tiene su propio piloto: solo sale si está
     * encendido el envío y el de precios, y el SKU está habilitado; y el descuento debe quedar bajo el precio de lista que Ripley tiene.
     * Lo que no sale se explica en `avisos`; nunca lanza error.
     */
    private async enviarDescuentoGeneralARipley(
        scope: SyncScope,
        product: Product,
        pedido: DescuentoPedido,
        /** Con el modo revisión: en vez de enviarlo, se crea una solicitud de aprobación por cada oferta de Ripley. */
        comoSolicitud = false,
    ): Promise<{ enviados: number; avisos: string[] }> {
        const enlaces = await this.listingLinkRepository.find({
            where: { product: { id: product.id }, marketplace: 'ripley', syncStatus: In(['published', 'paused']), connection: { store: { id: scope.storeId } } },
            relations: { connection: true },
        });
        if (!enlaces.length) return { enviados: 0, avisos: [] };
        if (process.env.RIPLEY_PUSH_ENABLED !== 'true' || !skuPermitidoParaRipley(product.sku) || process.env.RIPLEY_PUSH_PRICE !== 'true') {
            return { enviados: 0, avisos: ['Ripley no recibió el descuento: el envío de precios a Ripley todavía no está habilitado para este SKU.'] };
        }
        let enviados = 0;
        const avisos: string[] = [];
        for (const e of enlaces) {
            if (!e.connection || e.pausedByUser) continue;
            if (pedido.precio === null) {
                if (e.salePrice == null) continue; // Ripley no tiene descuento que quitar
            } else {
                const lista = e.regularPrice ?? e.lastPriceSynced;
                if (lista == null) { avisos.push('Ripley no recibió el descuento: todavía no se leyó el precio de la oferta (pulsa «Actualizar ahora»).'); continue; }
                if (!(pedido.precio > 0 && pedido.precio < Number(lista))) {
                    avisos.push(`Ripley no recibió el descuento: debe ser menor que su precio de lista (${Number(lista).toFixed(2)}).`);
                    continue;
                }
            }
            if (comoSolicitud) {
                await this.changeRequests.createPromoRequest(scope, product, {
                    marketplace: 'ripley',
                    connectionId: e.connection.id,
                    previous: e.salePrice != null ? String(Number(e.salePrice)) : '',
                    next: valorDeDescuento(pedido),
                });
            } else {
                await this.syncQueue.add('inventory', { productId: product.id, userId: scope.userId, marketplace: 'ripley', connectionId: e.connection.id, conDescuento: true, descuento: pedido });
            }
            enviados++;
        }
        return { enviados, avisos: [...new Set(avisos)] };
    }

    /**
     * Diagnóstico de SOLO LECTURA de por qué una publicación de Mercado Libre acepta o rechaza un descuento: pregunta a Mercado Libre
     * por la publicación (estado, tipo de exposición, ventas), la reputación de la cuenta y las promociones que ya tiene.
     * No escribe nada en Mercado Libre.
     */
    async diagnosticoDeDescuentoMeli(scope: SyncScope, listingId: string) {
        const enlace = await this.listingLinkRepository.findOne({
            where: { id: listingId, marketplace: 'mercadolibre', connection: { store: { id: scope.storeId } } },
            relations: { connection: true, product: true },
        });
        if (!enlace?.connection) throw new NotFoundException('No se encontró esa publicación de Mercado Libre en esta tienda.');
        const conexion = await this.getValidConnectionById(enlace.connection.id);
        const { items, notFound } = await this.meliApi.getItems(conexion.accessToken, [enlace.externalId]);
        const item = items[0];
        if (!item) return { publicacion: null, hallazgos: [notFound.length ? 'Mercado Libre dice que esa publicación ya no existe.' : 'Mercado Libre no devolvió datos de la publicación.'] };

        const vendedor = await this.meliApi.getSellerInfo(conexion.accessToken, conexion.externalUserId).catch((e: any) => ({ error: String(e?.message ?? e).slice(0, 200) }));
        const promociones = await this.meliApi.getItemPromotions(conexion.accessToken, enlace.externalId).catch((e: any) => [{ error: String(e?.message ?? e).slice(0, 300) }]);

        const rep = vendedor?.seller_reputation ?? {};
        const nivel: string | null = rep.level_id ?? null;
        const hallazgos: string[] = [];
        if (!nivel) hallazgos.push('La cuenta no tiene nivel de reputación: Mercado Libre podría no admitir descuentos.');
        else if (/red|orange/i.test(nivel)) hallazgos.push(`La reputación de la cuenta es «${nivel}» (baja): es el motivo más probable del rechazo. En otra cuenta con reputación amarilla sí se aceptó un descuento.`);
        if (item.status !== 'active') hallazgos.push(`La publicación está en estado «${item.status}»: debe estar activa.`);
        if (item.condition !== 'new') hallazgos.push(`La condición es «${item.condition}»: debe ser nueva.`);
        if (item.listing_type_id === 'free') hallazgos.push('La publicación tiene exposición gratuita: no admite descuentos.');
        if (!hallazgos.length) hallazgos.push('No se ve un motivo claro en los datos de la publicación ni de la cuenta; puede que Mercado Libre no la haya incluido como candidata.');

        return {
            publicacion: {
                id: item.id, estado: item.status, subEstado: item.sub_status, condicion: item.condition, exposicion: item.listing_type_id,
                precio: item.price, precioOriginal: item.original_price, vendidos: item.sold_quantity, disponibles: item.available_quantity,
                salud: item.health, etiquetas: item.tags, variaciones: Array.isArray(item.variations) ? item.variations.length : 0,
                catalogo: !!item.catalog_listing, tipoLogistica: item.shipping?.logistic_type ?? null,
            },
            vendedor: vendedor?.error ? vendedor : {
                id: vendedor?.id, apodo: vendedor?.nickname, reputacion: nivel, powerSeller: rep.power_seller_status ?? null,
                ventasCompletadas: rep.transactions?.completed ?? null, ventasTotales: rep.transactions?.total ?? null,
            },
            promociones,
            hallazgos,
        };
    }

    /**
     * El mismo descuento (en soles o en porcentaje, con fecha de fin) para varios productos y todos sus canales.
     * Cada producto se valida y se aplica por separado: uno que falle no frena a los demás.
     */
    async aplicarDescuentoGeneral(
        scope: SyncScope,
        dto: { productIds: string[]; modo: 'precio' | 'porcentaje'; valor: number; desde?: string | null; hasta?: string | null },
    ) {
        const resultados: { productId: string; sku?: string; ok: boolean; salePrice?: number; porcentaje?: number; message: string }[] = [];
        for (const id of [...new Set(dto.productIds ?? [])]) {
            try {
                const product = await this.findScopedProduct(scope, id);
                const c = calcularDescuento(Number(product.price), { modo: dto.modo, valor: Number(dto.valor), desde: dto.desde, hasta: dto.hasta });
                const r = await this.setPromo(scope, id, { salePrice: c.salePrice, saleStartDate: c.desde, saleEndDate: c.hasta });
                resultados.push({ productId: id, sku: product.sku, ok: true, salePrice: c.salePrice, porcentaje: c.porcentaje, message: r.message });
            } catch (error: any) {
                resultados.push({ productId: id, ok: false, message: String(error?.message ?? 'No se pudo aplicar el descuento.') });
            }
        }
        const ok = resultados.filter(r => r.ok).length;
        return { total: resultados.length, aplicados: ok, fallidos: resultados.length - ok, resultados };
    }

    /** Quita el descuento general de varios productos. */
    async quitarDescuentoGeneral(scope: SyncScope, productIds: string[]) {
        const resultados: { productId: string; ok: boolean; message: string }[] = [];
        for (const id of [...new Set(productIds ?? [])]) {
            try {
                const r = await this.setPromo(scope, id, { salePrice: null });
                resultados.push({ productId: id, ok: true, message: r.message });
            } catch (error: any) {
                resultados.push({ productId: id, ok: false, message: String(error?.message ?? 'No se pudo quitar el descuento.') });
            }
        }
        const ok = resultados.filter(r => r.ok).length;
        return { total: resultados.length, quitados: ok, fallidos: resultados.length - ok, resultados };
    }

    async getProductSyncStatus(scope: SyncScope, productId: string) {
        const product = await this.findScopedProduct(scope, productId);
        const links = await this.listingLinkRepository.find({
            where: { product: { id: productId }, connection: { store: { id: scope.storeId } } },
            relations: { connection: true },
        });
        return {
            productId,
            sku: product.sku,
            stock: product.stock,
            price: product.price,
            listings: links.map(l => ({
                marketplace: l.marketplace,
                connectionId: l.connection?.id ?? null,
                accountLabel: l.connection?.label || l.connection?.externalNickname || null,
                externalId: l.externalId,
                permalink: l.permalink,
                syncStatus: l.syncStatus,
                lastStockSynced: l.lastStockSynced,
                lastPriceSynced: l.lastPriceSynced,
                lastSyncedAt: l.lastSyncedAt,
                lastError: l.lastError,
            })),
        };
    }

    private describeApiError(error: any): string {
        const apiMessage = error?.response?.data?.message;
        const causes = error?.response?.data?.cause
            ?.map((c: any) => c?.message)
            .filter(Boolean)
            .join('; ');
        return [apiMessage, causes].filter(Boolean).join(' — ') || error?.message || 'Error desconocido';
    }
}
