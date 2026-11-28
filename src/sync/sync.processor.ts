import { Optional } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import { SyncService } from './sync.service';
import { ChangeRequestsService } from './change-requests.service';
import { YavendioSyncService } from './yavendio/yavendio-sync.service';
import { PlanInvalido, WooPublicacionService } from './woo/woo-publicacion.service';
import { RipleyPublicacionService } from './ripley/ripley-publicacion.service';

/**
 * Background worker for every marketplace-sync job:
 *  - 'publish':    create the listing on the marketplace
 *  - 'inventory':  push local stock/price to a published listing
 *  - 'falabella-feed': check how a batch sent to Falabella turned out
 *  - 'falabella-order': pull recent Falabella orders after a webhook ping
 *  - 'meli-order': apply a Mercado Libre sale to local stock and propagate
 *  - 'poll-orders': periodic pass that pulls recent sales from every account
 */
/** Cuándo salió el último lote de cada cuenta de Falabella (para espaciarlos). */
const ULTIMO_LOTE_FALABELLA = new Map<string, number>();

@Processor('marketplace-sync-queue')
export class SyncProcessor extends WorkerHost {
    constructor(
        private readonly syncService: SyncService,
        private readonly changeRequests: ChangeRequestsService,
        private readonly yavendio: YavendioSyncService,
        private readonly woo: WooPublicacionService,
        @Optional() private readonly ripley?: RipleyPublicacionService,
    ) {
        super();
    }

    async process(job: Job<any, any, string>): Promise<any> {
        console.log(`[SyncProcessor] Job ${job.id} (${job.name})`, job.data);

        switch (job.name) {
            case 'publish': {
                const { productId, userId, storeId, marketplace, connectionId } = job.data;
                if (marketplace === 'mercadolibre') {
                    const link = await this.syncService.publishToMeli(productId, userId, connectionId);
                    return { status: 'published', externalId: link.externalId };
                }
                if (marketplace === 'falabella' && Array.isArray(job.data.productIds) && job.data.productIds.length > 1) {
                    // Un grupo entero en un solo envío.
                    const ids: string[] = job.data.productIds;
                    try {
                        const resultado = await this.syncService.publicarFamiliaEnFalabella({ userId, storeId }, connectionId, ids);
                        if (resultado.enviados === 0) {
                            if (/^ya (est[aá] publicado|exist[ií]a)/.test(resultado.rechazados[0]?.motivo ?? '')) return { status: 'ya-publicado' };
                            throw new UnrecoverableError(resultado.rechazados[0]?.motivo || 'Ninguna variante cumple los requisitos de Falabella.');
                        }
                        return { status: 'enviado', feeds: resultado.lotes.map((l) => l.feedId), enviados: resultado.enviados };
                    } catch (error: any) {
                        const ultimo = error instanceof UnrecoverableError || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
                        if (ultimo && !(error instanceof UnrecoverableError)) {
                            for (const id of ids) await this.syncService.marcarPublicacionFallida(id, connectionId, userId, error?.message ?? 'error desconocido');
                        }
                        throw error;
                    }
                }
                if (marketplace === 'falabella') {
                    // Publicar de a uno pasa por el mismo camino que el lote:
                    // así hay una sola forma de hablar con Falabella, y un
                    // producto suelto es simplemente un lote de uno.
                    try {
                        const resultado = await this.syncService.publishBatchToFalabella({ userId, storeId }, connectionId, [productId]);
                        // Si ya estaba en Falabella (publicado o vinculado) no es un fallo: no hay nada más que enviar.
                        if (resultado.enviados === 0 && /^ya (est[aá] publicado|exist[ií]a)/.test(resultado.rechazados[0]?.motivo ?? "")) {
                            return { status: "ya-publicado" };
                        }
                        if (resultado.enviados === 0) {
                            // No cumple lo que pide Falabella: reintentar no cambiaría nada.
                            throw new UnrecoverableError(resultado.rechazados[0]?.motivo || 'El producto no cumple los requisitos de Falabella.');
                        }
                        return { status: 'enviado', feed: resultado.lotes[0]?.feedId };
                    } catch (error: any) {
                        // Con el último intento (o un fallo sin remedio) el motivo queda en el producto y se avisa; antes se perdía.
                        const ultimo = error instanceof UnrecoverableError || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
                        if (ultimo) await this.syncService.marcarPublicacionFallida(productId, connectionId, userId, error?.message ?? 'error desconocido');
                        throw error;
                    }
                }
                if (marketplace === 'yavendio') {
                    try {
                        const r = await this.yavendio.publish(productId, userId, connectionId);
                        return { status: 'published', externalId: r.externalId, creadas: r.creadas };
                    } catch (error: any) {
                        // Un plan que Yavendió rechazaría (sin precio, valor de eje faltante…) no mejora reintentando.
                        if (error?.status === 400 || error?.response?.statusCode === 400) {
                            await this.yavendio.marcarFallida(productId, connectionId, userId, error?.message ?? 'error desconocido');
                            throw new UnrecoverableError(error?.message ?? 'El producto no cumple lo que pide Yavendió.');
                        }
                        if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) await this.yavendio.marcarFallida(productId, connectionId, userId, error?.message ?? 'error desconocido');
                        throw error;
                    }
                }
                if (marketplace === 'woocommerce') {
                    try {
                        const r = await this.woo.publish(productId, userId, connectionId);
                        return { status: r.publicado ? 'publicado' : 'borrador', externalId: r.externalId, creadas: r.creadas };
                    } catch (error: any) {
                        // Un producto que WooCommerce no puede recibir (sin precio, SKU repetido, valor de eje faltante…) no mejora reintentando.
                        if (error instanceof PlanInvalido) {
                            await this.woo.marcarFallida(productId, connectionId, userId, error.message);
                            throw new UnrecoverableError(error.message);
                        }
                        if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) await this.woo.marcarFallida(productId, connectionId, userId, error?.message ?? 'error desconocido');
                        throw error;
                    }
                }
                if (marketplace === 'ripley') {
                    // Mismo camino que «Publicar» en Ripley desde su pantalla: vista previa, validaciones y los interruptores del servidor.
                    // Lo que la persona confirmó al pulsar Publicar es la confirmación expresa. Un fallo no mejora reintentando.
                    if (!this.ripley) throw new UnrecoverableError('La publicación en Ripley no está disponible en este servidor.');
                    try {
                        const r = await this.ripley.publicar({ userId, storeId }, productId, { alGrupo: job.data.alGrupo === true, confirmar: true, connectionId });
                        await this.syncService.avisarEnvioARipley(userId, productId, { ok: true, texto: `Se envió a Ripley (${(r.enviados ?? []).length} producto(s), importación ${r.importId}). Ripley lo revisa y lo aprueba antes de mostrarlo.`, sku: r.enviados?.[0] });
                        return { status: 'enviado', importId: r.importId, enviados: r.enviados };
                    } catch (error: any) {
                        const motivo = String(error?.response?.message ?? error?.message ?? 'error desconocido');
                        await this.syncService.avisarEnvioARipley(userId, productId, { ok: false, texto: motivo });
                        throw new UnrecoverableError(motivo);
                    }
                }
                throw new Error(`Marketplace no soportado aún: ${marketplace}`);
            }

            case 'inventory': {
                const { productId, marketplace, connectionId, changeRequestId, conPrecio, conStock, conDescuento, descuento } = job.data;
                try {
                    let result: any;
                    if (marketplace === 'mercadolibre') {
                        const intento = Number(job.data.intentoDeDescuento ?? 0);
                        const descuentoMeli = await this.syncService.pushInventoryToMeli(productId, connectionId, intento);
                        if (descuentoMeli && descuentoMeli.reintentar) {
                            // La solicitud sigue «aprobada» hasta saber cómo termina.
                            await this.syncService.reintentarDescuentoMeli(job.data, intento + 1);
                            return { status: 'reintento', message: descuentoMeli.motivo };
                        }
                        // Un cambio de descuento que no entró no puede quedar como «Enviado».
                        if (descuentoMeli && descuentoMeli.motivo && conDescuento && changeRequestId) {
                            await this.changeRequests.markResult(changeRequestId, false, descuentoMeli.motivo);
                            return { status: 'error', message: descuentoMeli.motivo };
                        }
                        result = { status: 'synced' };
                    } else if (marketplace === 'falabella') {
                        result = await this.syncService.pushInventoryToFalabella(productId, connectionId);
                    } else if (marketplace === 'yavendio') {
                        await this.yavendio.pushInventory(productId, connectionId);
                        result = { status: 'synced' };
                    } else if (this.syncService.hasChannel(marketplace)) {
                        const r = await this.syncService.pushInventoryToChannel(marketplace, productId, connectionId, { conPrecio, conStock, conDescuento, descuento });
                        result = r && 'omitido' in r ? { status: 'omitido', message: r.omitido } : { status: 'synced' };
                    } else {
                        throw new Error(`Marketplace no soportado aún: ${marketplace}`);
                    }
                    // Si el envío nació de una aprobación, se cierra la solicitud: «Enviado» solo si de verdad salió.
                    if (changeRequestId) {
                        if (result?.status === 'omitido') await this.changeRequests.markSkipped(changeRequestId, result.message);
                        else await this.changeRequests.markResult(changeRequestId, true);
                    }
                    return result;
                } catch (error: any) {
                    if (changeRequestId) await this.changeRequests.markResult(changeRequestId, false, error?.message);
                    throw error;
                }
            }

            case 'falabella-lote': {
                // Varias aprobaciones de Falabella juntas: un feed de precio y uno de stock para todas (ver pushInventoryLoteFalabella).
                const { connectionId } = job.data;
                const espera = ChangeRequestsService.ESPERA_ENTRE_LOTES_FALABELLA_MS;
                const falta = espera - (Date.now() - (ULTIMO_LOTE_FALABELLA.get(connectionId) ?? 0));
                if (falta > 0) {
                    await this.changeRequests.programarLoteFalabella(connectionId, falta + 1000, true);
                    return { status: 'esperando' };
                }
                const pedidas = await this.changeRequests.aprobadasDeFalabella(connectionId);
                if (!pedidas.length) return { status: 'nada que enviar' };
                ULTIMO_LOTE_FALABELLA.set(connectionId, Date.now());
                try {
                    const { porProducto, limitado } = await this.syncService.pushInventoryLoteFalabella(pedidas.map((r) => r.product.id), connectionId);
                    for (const r of pedidas) {
                        const res = porProducto.get(r.product.id);
                        if (!res || res.status === 'limitado') continue; // Falabella pidió esperar: sigue aprobada y va en el próximo lote
                        if (res.status === 'error') await this.changeRequests.markResult(r.id, false, res.message);
                        else if (res.status === 'omitido') await this.changeRequests.markSkipped(r.id, 'La publicación de Falabella no está disponible para enviar el cambio.');
                        else await this.changeRequests.markResult(r.id, true);
                    }
                    if (limitado || await this.changeRequests.hayAprobadasDeFalabella(connectionId)) {
                        await this.changeRequests.programarLoteFalabella(connectionId, espera, true);
                    }
                    return { status: limitado ? 'limitado' : 'enviado', solicitudes: pedidas.length };
                } catch (error: any) {
                    // Un fallo inesperado no debe dejar las solicitudes aprobadas sin lote: se vuelve a intentar.
                    console.error('[SyncProcessor] falabella-lote falló:', error?.message);
                    await this.changeRequests.programarLoteFalabella(connectionId, espera, true);
                    return { status: 'error', message: error?.message };
                }
            }

            case 'falabella-feed': {
                // Falabella procesa los lotes en segundo plano: esto pregunta
                // cómo fue y, si aún no terminó, se reprograma solo.
                const { feedRecordId, userId, intento = 0 } = job.data;
                try {
                    return await this.syncService.checkFalabellaFeed(feedRecordId, userId, intento);
                } catch (error: any) {
                    // Un fallo al comprobar no debe dejar el producto en «Publicando…»: se vuelve a intentar.
                    return this.syncService.reintentarRevisionDeFeed(feedRecordId, userId, intento, error?.message ?? 'error desconocido');
                }
            }

            case 'content-update': {
                // Se guardó un cambio en el producto: se manda a cada canal donde está publicado.
                const { productId, connectionId, marketplace } = job.data;
                const r = await this.syncService.runContentSync(productId, connectionId, marketplace);
                return { status: r.ok ? 'enviado' : 'omitido', message: r.message };
            }

            case 'poll-orders': {
                // Pasada periódica: ventas recientes de todas las cuentas.
                return this.syncService.pollAllOrders();
            }

            case 'meli-descuentos': {
                // Pasada diaria: cada publicación de Mercado Libre con descuento pasa a la promoción que le toca hoy.
                return this.syncService.renovarDescuentosMeli();
            }

            case 'sync-listings': {
                // Pasada periódica: estado de las publicaciones de todas las cuentas.
                return this.syncService.refreshAllListings();
            }

            case 'falabella-qc': {
                // Falabella avisó de un cambio de calidad: se leen los estados y se actualizan las fichas.
                const { connectionId, skus, intento } = job.data;
                return this.syncService.refreshFalabellaQc(connectionId, skus ?? [], Number(intento) || 0);
            }

            case 'falabella-order': {
                // Se consultan los pedidos recientes: el aviso solo dice que
                // algo pasó, los datos buenos vienen de la API.
                const { userId, connectionId } = job.data;
                return this.syncService.processFalabellaOrders({ userId, connectionId });
            }

            case 'meli-order': {
                const { resource, meliUserId } = job.data;
                await this.syncService.processMeliOrder(resource, meliUserId);
                return { status: 'processed' };
            }

            default:
                console.warn(`[SyncProcessor] Job desconocido: ${job.name}`);
                return null;
        }
    }
}
