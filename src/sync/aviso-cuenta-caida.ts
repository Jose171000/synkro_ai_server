import type Redis from 'ioredis';
import type { CreateNotificationInput } from '../notifications/notifications.service';

/** Fallas seguidas antes de avisar: con la consulta cada 5 minutos, unos 15 minutos sin poder leer la cuenta. */
export const FALLAS_PARA_AVISAR = 3;
/** Mientras siga fallando, se recuerda una vez al día como mucho. */
const RECORDAR_CADA_SEGUNDOS = 24 * 3600;
/** El contador se olvida solo si la cuenta deja de consultarse (desconectada, tienda borrada…). */
const OLVIDAR_SEGUNDOS = 7 * 24 * 3600;

const claveFallas = (id: string) => `sync:cuenta-caida:fallas:${id}`;
const claveAviso = (id: string) => `sync:cuenta-caida:avisada:${id}`;

export interface CuentaVigilada {
    id: string;
    marketplace: string;
    /** Nombre del canal para mostrar («Intercorp»). */
    canal: string;
    /** Nombre de la cuenta («Intercorp - Nodo Shop»). */
    nombre: string;
    /** Quién recibe el aviso: el dueño de la cuenta conectada. */
    ownerId: string;
}

type Avisar = (ownerId: string, aviso: CreateNotificationInput) => Promise<void>;

/**
 * Cuando una cuenta conectada deja de responder en la consulta periódica de ventas (contraseña cambiada, clave revocada, canal caído),
 * hasta ahora solo quedaba en el registro del servidor. Esto avisa a la persona: después de varias fallas seguidas (una sola puede ser un
 * corte de segundos), como mucho una vez al día mientras siga igual, y otra vez cuando la cuenta vuelve a responder.
 * La cuenta no se desactiva: Synkro sigue intentando y, en cuanto responde, recupera las ventas que se perdieron.
 */
export class AvisoDeCuentaCaida {
    constructor(private readonly redis: Pick<Redis, 'incr' | 'expire' | 'get' | 'set' | 'del'>, private readonly avisar: Avisar) {}

    async fallo(cuenta: CuentaVigilada, motivo: string): Promise<void> {
        try {
            const fallas = await this.redis.incr(claveFallas(cuenta.id));
            await this.redis.expire(claveFallas(cuenta.id), OLVIDAR_SEGUNDOS);
            if (fallas < FALLAS_PARA_AVISAR) return;
            // Solo uno a la vez: si ya se avisó en las últimas 24 h, no se repite.
            const primera = await this.redis.set(claveAviso(cuenta.id), String(Date.now()), 'EX', RECORDAR_CADA_SEGUNDOS, 'NX');
            if (primera !== 'OK') return;
            await this.avisar(cuenta.ownerId, {
                type: 'connection',
                severity: 'error',
                title: `${cuenta.canal} no responde: ${cuenta.nombre}`,
                body:
                    `Synkro no puede leer las ventas de esta cuenta desde hace un rato. Motivo: ${recortar(motivo)} ` +
                    `Mientras tanto no se registran sus ventas ni se descuenta su stock. Synkro lo sigue intentando solo; si cambiaste la ` +
                    `contraseña o la clave, vuelve a conectar la cuenta en Marketplaces.`,
                marketplace: cuenta.marketplace,
                meta: { connectionId: cuenta.id },
            });
        } catch {
            // Un problema de Redis o al guardar el aviso no debe romper la consulta de las demás cuentas.
        }
    }

    async funciono(cuenta: CuentaVigilada): Promise<void> {
        try {
            const avisada = await this.redis.get(claveAviso(cuenta.id));
            await this.redis.del(claveFallas(cuenta.id), claveAviso(cuenta.id));
            if (!avisada) return;
            await this.avisar(cuenta.ownerId, {
                type: 'connection',
                severity: 'success',
                title: `${cuenta.canal} volvió a responder: ${cuenta.nombre}`,
                body: 'Synkro ya lee de nuevo sus ventas y trae las recientes. Si estuvo sin responder más de dos días, usa «Importar historial» en Ventas para traer las que falten.',
                marketplace: cuenta.marketplace,
                meta: { connectionId: cuenta.id },
            });
        } catch {
            // Igual que arriba: nunca rompe la consulta.
        }
    }
}

function recortar(motivo: string): string {
    const t = String(motivo ?? '').trim() || 'error desconocido.';
    const corto = t.length > 300 ? `${t.slice(0, 300)}…` : t;
    return /[.!?…]$/.test(corto) ? corto : `${corto}.`;
}
