import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { Repository } from 'typeorm';
import { ListingLink } from './entities/listing-link.entity';
import { Store } from '../stores/entities/store.entity';
import { ListingActionsService, ResultadoDeCanal } from './listing-actions.service';
import { FalabellaApiService } from './falabella/falabella-api.service';
import { SyncScope, SyncService } from './sync.service';
import { NotificationsService } from '../notifications/notifications.service';

export const COLA_DE_RETIRO = 'retiro-queue';
export type AccionDeRetiro = 'pause' | 'remove';

/** Los canales que Synkro puede pausar o quitar. */
const CONTROLABLES = ['mercadolibre', 'falabella', 'ripley', 'woocommerce'];
const ADMITE: Record<AccionDeRetiro, string[]> = { pause: ['published'], remove: ['published', 'paused', 'error', 'pending'] };
const NOMBRES: Record<string, string> = { mercadolibre: 'Mercado Libre', falabella: 'Falabella', ripley: 'Ripley', woocommerce: 'WooCommerce', shopify: 'Shopify', yavendio: 'Yavendió' };

export const SKUS_POR_ENVIO_A_FALABELLA = 50;
const MAX_FALLOS_GUARDADOS = 500;
const pausa = (ms: number) => (process.env.NODE_ENV === 'test' ? Promise.resolve() : new Promise<void>((ok) => setTimeout(ok, ms)));

export interface PedidoDeRetiro {
    accion: AccionDeRetiro;
    connectionIds: string[];
    /** También lo de productos que se importaron del canal (el cliente ya los tenía). Por defecto, no. */
    incluirImportados?: boolean;
    excluirProductIds?: string[];
    /** WooCommerce: borrar de forma definitiva en vez de mandar a la papelera. */
    wooDefinitivo?: boolean;
}

export interface AvanceDeRetiro {
    total: number;
    hechos: number;
    bien: number;
    fallos: { sku: string; canal: string; cuenta: string | null; motivo: string }[];
}

export interface DatosDelTrabajo extends PedidoDeRetiro { storeId: string; userId: string }

const estadoEfectivo = (e: ListingLink) => (e.pausedByUser && e.syncStatus === 'published' ? 'paused' : e.syncStatus);
const cuentaDe = (e: ListingLink) => e.connection?.label || e.connection?.externalNickname || e.connection?.externalUserId || null;

/**
 * Pausar o quitar de una vez las publicaciones de una tienda, en todos o en algunos de sus canales. Los productos se quedan en Synkro.
 * Por defecto solo toca lo de productos creados en Synkro: lo importado del canal ya era del cliente. Corre en su propia cola (no
 * frena el envío de stock de las demás tiendas) y es repetible: lo ya retirado no se vuelve a tocar.
 */
@Injectable()
export class RetiroMasivoService {
    private readonly logger = new Logger(RetiroMasivoService.name);

    constructor(
        @InjectRepository(ListingLink) private readonly enlaces: Repository<ListingLink>,
        @InjectRepository(Store) private readonly tiendas: Repository<Store>,
        private readonly acciones: ListingActionsService,
        private readonly falabella: FalabellaApiService,
        private readonly sync: SyncService,
        private readonly avisos: NotificationsService,
        @InjectQueue(COLA_DE_RETIRO) private readonly cola: Queue,
    ) { }

    private enlacesDeLaTienda(storeId: string) {
        return this.enlaces.find({ where: { connection: { store: { id: storeId } } }, relations: { product: true, connection: true } });
    }

    private async nombreDe(storeId: string): Promise<string> {
        return (await this.tiendas.findOne({ where: { id: storeId } }))?.name ?? '';
    }

    /** Lo que hay en cada canal, producto por producto. No cambia nada. */
    async vistaPrevia(scope: SyncScope) {
        const vivos = (await this.enlacesDeLaTienda(scope.storeId)).filter((e) => e.product && e.connection && e.syncStatus !== 'removed');
        const cuentas = new Map<string, { connectionId: string; marketplace: string; cuenta: string | null; controlable: boolean }>();
        const productos = new Map<string, { productId: string; sku: string; nombre: string; importado: boolean; publicaciones: { connectionId: string; estado: string }[] }>();
        for (const e of vivos) {
            const connectionId = e.connection!.id;
            cuentas.set(connectionId, { connectionId, marketplace: e.marketplace, cuenta: cuentaDe(e), controlable: CONTROLABLES.includes(e.marketplace) });
            const p = productos.get(e.product.id) ?? { productId: e.product.id, sku: e.product.sku, nombre: e.product.name, importado: !!e.product.importedFrom, publicaciones: [] };
            p.publicaciones.push({ connectionId, estado: estadoEfectivo(e) });
            productos.set(e.product.id, p);
        }
        return {
            tienda: await this.nombreDe(scope.storeId),
            cuentas: [...cuentas.values()].sort((a, b) => a.marketplace.localeCompare(b.marketplace)),
            productos: [...productos.values()].sort((a, b) => String(a.sku).localeCompare(String(b.sku))),
        };
    }

    /** Las publicaciones a las que se aplicaría el pedido, y las que no se pueden tocar sin arrastrar otras. */
    async elegir(storeId: string, pedido: PedidoDeRetiro): Promise<{ elegidos: ListingLink[]; descartados: { enlace: ListingLink; motivo: string }[] }> {
        const todos = (await this.enlacesDeLaTienda(storeId)).filter((e) => e.product && e.connection);
        const cuentas = new Set(pedido.connectionIds);
        const excluidos = new Set(pedido.excluirProductIds ?? []);
        const candidatos = todos.filter((e) => cuentas.has(e.connection!.id)
            && CONTROLABLES.includes(e.marketplace)
            && ADMITE[pedido.accion].includes(estadoEfectivo(e))
            && (pedido.incluirImportados || !e.product.importedFrom)
            && !excluidos.has(e.product.id));

        // Mercado Libre: las variantes comparten publicación. Si alguna no está elegida, cerrarla o pausarla la arrastraría.
        const elegidosPorId = new Set(candidatos.map((e) => e.id));
        const clave = (e: ListingLink) => `${e.connection!.id}|${e.externalId}`;
        const compartidas = new Set(todos
            .filter((e) => e.marketplace === 'mercadolibre' && e.variationId && e.syncStatus !== 'removed' && !elegidosPorId.has(e.id))
            .filter((e) => pedido.incluirImportados ? excluidos.has(e.product.id) : !!e.product.importedFrom || excluidos.has(e.product.id))
            .map(clave));

        const elegidos: ListingLink[] = [];
        const descartados: { enlace: ListingLink; motivo: string }[] = [];
        for (const e of candidatos) {
            if (e.marketplace === 'mercadolibre' && e.variationId && compartidas.has(clave(e))) {
                descartados.push({ enlace: e, motivo: 'Comparte publicación en Mercado Libre con variantes que no están elegidas: no se tocó.' });
            } else elegidos.push(e);
        }
        return { elegidos, descartados };
    }

    async iniciar(scope: SyncScope, pedido: PedidoDeRetiro, confirmacion: string) {
        const nombre = await this.nombreDe(scope.storeId);
        if (!nombre || String(confirmacion ?? '').trim().toLowerCase() !== nombre.trim().toLowerCase()) {
            throw new BadRequestException(`Para confirmar, escribe el nombre de la tienda: «${nombre}».`);
        }
        const { elegidos } = await this.elegir(scope.storeId, pedido);
        if (!elegidos.length) throw new BadRequestException('Con esa selección no hay publicaciones que retirar.');
        const enCurso = await this.cola.getJobs(['active', 'waiting', 'delayed']);
        if (enCurso.some((j) => j?.data?.storeId === scope.storeId)) throw new BadRequestException('Ya hay un retiro en marcha en esta tienda. Espera a que termine.');

        const datos: DatosDelTrabajo = {
            accion: pedido.accion, connectionIds: pedido.connectionIds, incluirImportados: !!pedido.incluirImportados,
            excluirProductIds: pedido.excluirProductIds ?? [], wooDefinitivo: !!pedido.wooDefinitivo, storeId: scope.storeId, userId: scope.userId,
        };
        const trabajo = await this.cola.add('retirar', datos, { attempts: 1, removeOnComplete: { age: 30 * 86_400 }, removeOnFail: { age: 30 * 86_400 } });
        this.logger.log(`Retiro masivo ${trabajo.id}: ${pedido.accion} de ${elegidos.length} publicaciones de «${nombre}», pedido por ${scope.userId}.`);
        return { id: trabajo.id, total: elegidos.length };
    }

    /** Cómo va (o cómo terminó) el último retiro de la tienda; null si nunca hubo uno reciente. */
    async estado(scope: SyncScope) {
        const trabajos = (await this.cola.getJobs(['active', 'waiting', 'delayed', 'completed', 'failed']))
            .filter((j) => j?.data?.storeId === scope.storeId)
            .sort((a, b) => b.timestamp - a.timestamp);
        const j = trabajos[0];
        if (!j) return { ultimo: null };
        const situacion = await j.getState();
        const avance = ((j.returnvalue ?? j.progress) || null) as AvanceDeRetiro | null;
        return {
            ultimo: {
                id: j.id,
                accion: j.data.accion as AccionDeRetiro,
                estado: situacion === 'completed' ? 'terminado' : situacion === 'failed' ? 'interrumpido' : 'en_curso',
                pedidoEl: new Date(j.timestamp).toISOString(),
                total: avance?.total ?? 0, hechos: avance?.hechos ?? 0, bien: avance?.bien ?? 0, fallos: avance?.fallos ?? [],
            },
        };
    }

    /** El trabajo en sí (lo llama la cola). Un fallo en una publicación no detiene las demás. */
    async ejecutar(datos: DatosDelTrabajo, informar: (a: AvanceDeRetiro) => Promise<unknown> = async () => undefined): Promise<AvanceDeRetiro> {
        const { elegidos, descartados } = await this.elegir(datos.storeId, datos);
        const avance: AvanceDeRetiro = { total: elegidos.length + descartados.length, hechos: 0, bien: 0, fallos: [] };
        const anotar = (e: ListingLink, ok: boolean, motivo = '') => {
            avance.hechos++;
            if (ok) avance.bien++;
            else if (avance.fallos.length < MAX_FALLOS_GUARDADOS) avance.fallos.push({ sku: e.product.sku, canal: NOMBRES[e.marketplace] ?? e.marketplace, cuenta: cuentaDe(e), motivo: motivo.slice(0, 300) });
        };
        const delResultado = (propios: ListingLink[], resultados: ResultadoDeCanal[]) => {
            for (const e of propios) {
                const r = resultados.find((x) => x.linkId === e.id) ?? resultados[0];
                anotar(e, !!r?.ok, r?.message ?? 'sin respuesta del canal');
            }
        };
        const agrupar = (lista: ListingLink[], clave: (e: ListingLink) => string) => {
            const grupos = new Map<string, ListingLink[]>();
            for (const e of lista) grupos.set(clave(e), [...(grupos.get(clave(e)) ?? []), e]);
            return [...grupos.values()];
        };
        for (const d of descartados) anotar(d.enlace, false, d.motivo);

        // Falabella: muchos SKU por envío (de a uno se agota su límite de peticiones).
        for (const grupo of agrupar(elegidos.filter((e) => e.marketplace === 'falabella'), (e) => e.connection!.id)) {
            for (let i = 0; i < grupo.length; i += SKUS_POR_ENVIO_A_FALABELLA) {
                const tanda = grupo.slice(i, i + SKUS_POR_ENVIO_A_FALABELLA);
                try {
                    await this.enFalabella(tanda, datos.accion, datos.userId);
                    tanda.forEach((e) => anotar(e, true));
                } catch (error: any) {
                    tanda.forEach((e) => anotar(e, false, String(error?.response?.message ?? error?.message ?? 'error desconocido')));
                }
                await informar(avance);
                await pausa(3_000);
            }
        }

        // WooCommerce: una llamada por producto de la tienda (con sus variaciones juntas).
        for (const grupo of agrupar(elegidos.filter((e) => e.marketplace === 'woocommerce'), (e) => `${e.connection!.id}|${e.externalId || e.id}`)) {
            await this.aplicar(grupo, grupo, datos, delResultado, anotar);
            await informar(avance);
        }

        // Mercado Libre: una llamada por publicación (sus variantes cambian a la vez). Ripley: oferta por oferta.
        const sueltos = elegidos.filter((e) => e.marketplace === 'mercadolibre' || e.marketplace === 'ripley');
        for (const grupo of agrupar(sueltos, (e) => (e.marketplace === 'mercadolibre' && e.variationId ? `${e.connection!.id}|${e.externalId}` : e.id))) {
            await this.aplicar([grupo[0]], grupo, datos, delResultado, anotar);
            await informar(avance);
            await pausa(grupo[0].marketplace === 'ripley' ? 1_500 : 300);
        }

        await this.avisar(datos, avance);
        return avance;
    }

    private async aplicar(
        aEnviar: ListingLink[], delGrupo: ListingLink[], datos: DatosDelTrabajo,
        delResultado: (propios: ListingLink[], r: ResultadoDeCanal[]) => void, anotar: (e: ListingLink, ok: boolean, motivo?: string) => void,
    ) {
        try {
            const { results } = await this.acciones.aplicarAEnlaces(aEnviar, datos.accion, { wooDefinitivo: datos.wooDefinitivo });
            delResultado(delGrupo, results);
        } catch (error: any) {
            delGrupo.forEach((e) => anotar(e, false, String(error?.response?.message ?? error?.message ?? 'error desconocido')));
        }
    }

    private async enFalabella(tanda: ListingLink[], accion: AccionDeRetiro, userId: string) {
        const connectionId = tanda[0].connection!.id;
        const credenciales = await this.sync.getFalabellaCredentials(connectionId);
        const skus = [...new Set(tanda.map((e) => e.product.sku))];
        const feed = accion === 'remove'
            ? await this.falabella.productRemove(credenciales, skus)
            : await this.falabella.updateStock(credenciales, skus.map((sellerSku) => ({ sellerSku, quantity: 0 })), { operatorCode: this.sync.falabellaOperatorCode });
        for (const e of tanda) {
            e.lastError = null as any;
            e.pausedByUser = accion === 'pause';
            e.syncStatus = accion === 'pause' ? 'paused' : 'removed';
            if (accion === 'pause') e.lastStockSynced = 0;
            await this.enlaces.save(e);
        }
        // El seguimiento del envío es informativo: si no se puede anotar, el envío ya salió.
        for (const sku of skus) {
            await this.sync.registrarFeedFalabella(userId, connectionId, accion === 'remove' ? 'ProductRemove' : 'UpdateStock', sku, feed)
                .catch((error: any) => this.logger.warn(`No se pudo anotar el envío ${feed} (${sku}): ${error?.message}`));
        }
    }

    private async avisar(datos: DatosDelTrabajo, a: AvanceDeRetiro) {
        const tienda = await this.nombreDe(datos.storeId);
        const hecho = datos.accion === 'pause' ? 'pausadas' : 'quitadas';
        const mal = a.total - a.bien;
        await this.avisos.notify(datos.userId, {
            type: mal ? 'publish-error' : 'publish',
            severity: mal ? (a.bien ? 'warning' : 'error') : 'success',
            title: `Retiro masivo terminado — ${tienda}`,
            body: `${a.bien} de ${a.total} publicaciones ${hecho}.${mal ? ` ${mal} no se pudieron: revisa la lista en Marketplaces → Retirar en masa.` : ''}`,
            storeId: datos.storeId,
        } as any).catch(() => undefined);
    }
}
