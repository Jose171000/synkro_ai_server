import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { REDIS_CLIENT } from '../../redis/redis.constants';
import { ListingLink } from '../entities/listing-link.entity';
import { NotificationsService } from '../../notifications/notifications.service';
import { RipleyPublicacionService } from './ripley-publicacion.service';
import { ESPERA_ENTRE_ENVIOS_MS, RipleyTurnos } from './ripley-turnos';
import { skuPermitidoParaRipley } from './ripley-oferta';

export const COLA_DE_ACTUALIZACION_RIPLEY = 'ripley-actualizacion-queue';
/** Lo que se espera tras un guardado para juntar otros cambios en el mismo envío. */
export const ESPERA_PARA_JUNTAR_CAMBIOS_MS = 60_000;
/** Cuánto después de un envío se mira cómo lo procesó Ripley, y cuántas veces. */
export const ESPERAS_PARA_REVISAR_MS = [10 * 60_000, 40 * 60_000, 3 * 3_600_000];
/** Un producto que no puede salir (Ripley sigue con su envío anterior) se reintenta como mucho estas veces. */
export const MAX_REINTENTOS = 12;

export type ProgramacionDeRipley =
    | { estado: 'programado'; saldraA: string; esperando: number }
    | { estado: 'omitido'; motivo: string };

export interface TrabajoDeActualizacion { connectionId: string; storeId: string; userId: string }
export interface TrabajoDeRevision extends TrabajoDeActualizacion { importId: string | number; productImportId: string | number | null; skus: string[]; intento: number }

/**
 * Lo que se cambia en la ficha de un producto publicado en Ripley llega solo a Ripley: cada guardado anota el producto y un trabajo
 * los junta en UN envío (Ripley admite uno cada 15 minutos por cuenta). El envío lleva la oferta tal como está en Ripley, así que no
 * toca precio, stock ni descuento. Después se revisa cómo lo procesó Ripley y se avisa.
 */
@Injectable()
export class RipleyActualizacionService {
    private readonly logger = new Logger('RipleyActualizacion');

    constructor(
        @InjectRepository(ListingLink) private readonly enlaces: Repository<ListingLink>,
        private readonly publicacion: RipleyPublicacionService,
        private readonly turnos: RipleyTurnos,
        private readonly avisos: NotificationsService,
        @Inject(REDIS_CLIENT) private readonly redis: Redis,
        @InjectQueue(COLA_DE_ACTUALIZACION_RIPLEY) private readonly cola: Queue,
    ) { }

    private pendientes(connectionId: string) { return `ripley:actualizar:${connectionId}`; }
    private intentos(connectionId: string) { return `ripley:actualizar-intentos:${connectionId}`; }
    private idDelTrabajo(connectionId: string) { return `ripley-actualizar-${connectionId}`; }

    /** Anota el producto para el próximo envío a Ripley. null si no está publicado en Ripley. */
    async programar(scope: { userId: string; storeId: string }, productId: string): Promise<ProgramacionDeRipley | null> {
        const enlaces = (await this.enlaces.find({
            where: { product: { id: productId }, marketplace: 'ripley', syncStatus: 'published', connection: { store: { id: scope.storeId } } },
            relations: { product: true, connection: true },
        })).filter((e) => e.connection?.status === 'active');
        if (!enlaces.length) return null;

        const producto = enlaces[0].product;
        if (process.env.RIPLEY_PUBLISH_ENABLED !== 'true') return { estado: 'omitido', motivo: 'El envío a Ripley está apagado en el servidor.' };
        if (!skuPermitidoParaRipley(producto.sku, process.env.RIPLEY_PUBLISH_SKUS ?? '')) return { estado: 'omitido', motivo: 'Este SKU todavía no está habilitado para enviarse a Ripley (piloto).' };
        if (!String((producto.marketplaceIds as any)?.ripley_category_id ?? '').trim()) return { estado: 'omitido', motivo: 'Falta la categoría de Ripley: elígela en Canales → Revisar.' };

        let espera = 0;
        let esperando = 0;
        for (const e of enlaces) {
            const r = await this.encolar(e.connection!.id, scope, productId);
            espera = Math.max(espera, r.espera);
            esperando = Math.max(esperando, r.esperando);
        }
        return { estado: 'programado', saldraA: new Date(Date.now() + espera).toISOString(), esperando };
    }

    private async encolar(connectionId: string, scope: { userId: string; storeId: string }, productId: string): Promise<{ espera: number; esperando: number }> {
        const clave = this.pendientes(connectionId);
        await this.redis.sadd(clave, productId);
        await this.redis.expire(clave, 7 * 86_400);
        const esperando = Number(await this.redis.scard(clave)) || 1;

        const id = this.idDelTrabajo(connectionId);
        const existente = await this.cola.getJob(id);
        if (existente) {
            const activo = await existente.isActive();
            // Uno ya programado junta este cambio; uno que está corriendo lo recoge al terminar (vuelve a mirar los pendientes).
            return { espera: activo ? ESPERA_ENTRE_ENVIOS_MS : Math.max(0, existente.timestamp + (existente.opts?.delay ?? 0) - Date.now()), esperando };
        }
        const espera = Math.max(ESPERA_PARA_JUNTAR_CAMBIOS_MS, await this.turnos.msHastaElTurno(connectionId));
        const datos: TrabajoDeActualizacion = { connectionId, storeId: scope.storeId, userId: scope.userId };
        await this.cola.add('actualizar', datos, { jobId: id, delay: espera, attempts: 1, removeOnComplete: true, removeOnFail: true });
        return { espera, esperando };
    }

    /** El envío: junta todo lo pendiente de la cuenta en un solo archivo. */
    async ejecutar(d: TrabajoDeActualizacion): Promise<{ enviados: number; rechazados: number; porReintentar: number }> {
        const clave = this.pendientes(d.connectionId);
        const lectura = await this.redis.multi().smembers(clave).del(clave).exec();
        const ids = ((lectura?.[0]?.[1] as string[]) ?? []).filter(Boolean);
        if (!ids.length) return { enviados: 0, rechazados: 0, porReintentar: 0 };

        let r;
        try {
            r = await this.publicacion.publicarLote({ userId: d.userId, storeId: d.storeId }, ids, d.connectionId, { actualizacion: true });
        } catch (error: any) {
            this.logger.warn(`La actualización de ${ids.length} producto(s) en Ripley falló: ${error?.message}`);
            await this.redis.sadd(clave, ...ids);
            await this.reprogramar(d);
            return { enviados: 0, rechazados: 0, porReintentar: ids.length };
        }

        // Lo que no salió por algo pasajero (límite, envío anterior todavía en proceso) se vuelve a intentar, sin insistir para siempre.
        const rendidos: string[] = [];
        const reintentar: string[] = [];
        for (const id of r.porReintentar) {
            const veces = Number(await this.redis.hincrby(this.intentos(d.connectionId), id, 1));
            (veces > MAX_REINTENTOS ? rendidos : reintentar).push(id);
        }
        if (reintentar.length) await this.redis.sadd(clave, ...reintentar);
        const motivosDeRendicion = rendidos.map((id) => ({ id, sku: '', motivo: 'Ripley sigue procesando el envío anterior de este producto. Vuelve a guardarlo más tarde.' }));

        await this.avisar(d, r.enviados.map((e) => e.sku), [...r.rechazados, ...motivosDeRendicion], r.importId);
        if (r.importId) await this.programarRevision({ ...d, importId: r.importId, productImportId: r.productImportId ?? null, skus: r.enviados.map((e) => e.sku), intento: 0 });
        if (Number(await this.redis.scard(clave)) > 0) await this.reprogramar(d);
        return { enviados: r.enviados.length, rechazados: r.rechazados.length + rendidos.length, porReintentar: reintentar.length };
    }

    private async reprogramar(d: TrabajoDeActualizacion) {
        const espera = Math.max(ESPERA_PARA_JUNTAR_CAMBIOS_MS, await this.turnos.msHastaElTurno(d.connectionId), ESPERA_ENTRE_ENVIOS_MS);
        await this.cola.add('actualizar', d, { jobId: this.idDelTrabajo(d.connectionId), delay: espera, attempts: 1, removeOnComplete: true, removeOnFail: true }).catch(() => undefined);
    }

    private async programarRevision(t: TrabajoDeRevision) {
        const espera = ESPERAS_PARA_REVISAR_MS[Math.min(t.intento, ESPERAS_PARA_REVISAR_MS.length - 1)];
        await this.cola.add('revisar', t, { delay: espera, attempts: 1, removeOnComplete: true, removeOnFail: true }).catch(() => undefined);
    }

    /** Cómo procesó Ripley lo enviado: si sigue en curso, se vuelve a mirar más tarde. */
    async revisar(t: TrabajoDeRevision): Promise<{ resumen: string }> {
        const estado = await this.publicacion.estado({ userId: t.userId, storeId: t.storeId }, String(t.importId), t.productImportId ? String(t.productImportId) : undefined, t.connectionId);
        if (estado.resumen === 'en-curso') {
            if (t.intento + 1 < ESPERAS_PARA_REVISAR_MS.length) await this.programarRevision({ ...t, intento: t.intento + 1 });
            return { resumen: 'en-curso' };
        }
        const lista = t.skus.slice(0, 5).join(', ') + (t.skus.length > 5 ? '…' : '');
        if (estado.resumen === 'listo') {
            await this.notificar(t, 'publish', 'success', 'Ripley procesó la actualización', `Sin errores (${lista}). Ripley puede tardar un rato más en mostrarlo en su sitio.`);
        } else {
            const motivos = [...estado.errores.productos, ...estado.errores.ofertas].slice(0, 3).join(' · ');
            await this.notificar(t, 'publish-error', 'error', 'Ripley encontró errores en la actualización', `${lista}: ${motivos || 'revisa el envío en el portal de Ripley.'}`.slice(0, 500));
        }
        return { resumen: estado.resumen };
    }

    private async avisar(d: TrabajoDeActualizacion, enviados: string[], rechazados: { sku: string; motivo: string }[], importId: string | number | null) {
        if (enviados.length) {
            const lista = enviados.slice(0, 5).join(', ') + (enviados.length > 5 ? '…' : '');
            await this.notificar(d, 'publish', 'info', 'Actualización enviada a Ripley', `${enviados.length} producto(s): ${lista} (importación ${importId}). Ripley la revisa; te avisamos cuando termine.`);
        }
        if (rechazados.length) {
            const texto = rechazados.slice(0, 3).map((x) => `${x.sku ? `${x.sku}: ` : ''}${x.motivo}`).join(' · ');
            await this.notificar(d, 'publish-error', 'error', 'No se pudo actualizar en Ripley', `${rechazados.length} producto(s) no salieron. ${texto}`.slice(0, 500));
        }
    }

    private async notificar(d: TrabajoDeActualizacion, type: string, severity: 'info' | 'success' | 'warning' | 'error', title: string, body: string) {
        await this.avisos.notify(d.userId, { type, severity, title, body, marketplace: 'ripley', storeId: d.storeId } as any).catch(() => undefined);
    }
}
