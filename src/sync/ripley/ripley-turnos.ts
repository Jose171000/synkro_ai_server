import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../../redis/redis.constants';

/** Ripley admite un envío de productos cada 15 minutos por cuenta: se espera un poco más antes del siguiente. */
export const ESPERA_ENTRE_ENVIOS_MS = 16 * 60_000;

/**
 * El turno de envío de cada cuenta de Ripley. Todo envío de productos (carga masiva, publicación a mano, actualización automática)
 * anota aquí cuándo salió, para que los demás esperen su turno en vez de chocar con el límite.
 */
@Injectable()
export class RipleyTurnos {
    constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) { }

    private clave(connectionId: string) { return `ripley:ultimo-envio:${connectionId}`; }

    async marcarEnvio(connectionId: string): Promise<void> {
        try { await this.redis.set(this.clave(connectionId), String(Date.now()), 'EX', 3600); } catch { /* el turno es una ayuda: nunca debe frenar un envío ya hecho */ }
    }

    /** Cuánto falta para que esta cuenta pueda volver a enviar productos (0 si ya puede). */
    async msHastaElTurno(connectionId: string): Promise<number> {
        try {
            const ultimo = Number(await this.redis.get(this.clave(connectionId)));
            return Number.isFinite(ultimo) && ultimo > 0 ? Math.max(0, ultimo + ESPERA_ENTRE_ENVIOS_MS - Date.now()) : 0;
        } catch {
            return 0;
        }
    }
}
