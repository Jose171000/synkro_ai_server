import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { MarketplaceOrder } from '../sync/entities/marketplace-order.entity';
import { ESTADOS_QUE_NO_CUENTAN } from '../sync/estado-de-venta';
import { FuenteDeResultado, ResultadoClave } from './entities/strategy-objective.entity';

const DIA = 24 * 3600 * 1000;
const SOLO_FECHA = /^\d{4}-\d{2}-\d{2}$/;

/** Nombres que agrupan varios canales. */
export const ALIAS_DE_CANALES: Record<string, string[]> = { web: ['woocommerce', 'shopify'] };

/** Los canales que dijo la fuente, ya sin alias y sin repetidos. */
export const expandirCanales = (canales: readonly string[] | undefined): string[] => [...new Set((canales ?? []).flatMap((c) => ALIAS_DE_CANALES[c] ?? [c]))];

/** El día de hoy en Lima, como AAAA-MM-DD. */
export const hoyDeLima = (ahora = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(ahora);

/** El primer día del mes de Lima en que cae `ahora`. */
export const inicioDeMes = (ahora = new Date()) => `${hoyDeLima(ahora).slice(0, 7)}-01`;

/** La medianoche de ese día en Lima (UTC-5 todo el año). */
export const medianocheDeLima = (fecha: string) => new Date(`${fecha}T00:00:00-05:00`);

/** Desde qué día y hasta cuál (incluido) se cuenta una fuente de ventas o pedidos. */
export function periodoDe(fuente: Pick<FuenteDeResultado, 'desde'>, dueDate: string | null, ahora = new Date()): { desde: string; hasta: string | null } {
    return { desde: fuente.desde && SOLO_FECHA.test(fuente.desde) ? fuente.desde : inicioDeMes(ahora), hasta: dueDate && SOLO_FECHA.test(dueDate) ? dueDate : null };
}

const redondo = (n: number) => Math.round(n * 100) / 100;

export type ResultadoEnVivo = ResultadoClave & {
    /** El «vamos en» se calcula solo. */
    automatico: boolean;
    /** Para ventas y pedidos: lo que se está contando. */
    periodo?: { desde: string; hasta: string | null };
};

/**
 * El «vamos en» de los resultados clave que se miden solos. Ventas y pedidos salen de los pedidos de la tienda con el mismo criterio
 * que el Dashboard (sin cancelados, devueltos ni sin pagar; solo lo que pagó el cliente por los productos). Canales y productos, de
 * lo conectado y publicado.
 */
@Injectable()
export class ResultadosEnVivo {
    constructor(@InjectRepository(MarketplaceOrder) private readonly orders: Repository<MarketplaceOrder>) { }

    /** Los canales de la tienda: los conectados y los que ya tienen ventas. */
    async canalesDeTienda(storeId: string): Promise<string[]> {
        const filas: { marketplace: string }[] = await this.orders.query(
            `SELECT marketplace FROM marketplace_connections WHERE "storeId" = $1 UNION SELECT marketplace FROM marketplace_orders WHERE "storeId" = $1`,
            [storeId],
        );
        return [...new Set(filas.map((f) => f.marketplace))].sort();
    }

    async valor(storeId: string, fuente: FuenteDeResultado, dueDate: string | null, ahora = new Date()): Promise<number> {
        if (fuente.tipo === 'canales') {
            const [f] = await this.orders.query(`SELECT COUNT(DISTINCT marketplace)::int AS n FROM marketplace_connections WHERE "storeId" = $1 AND status = 'active'`, [storeId]);
            return Number(f?.n ?? 0);
        }
        const canales = expandirCanales(fuente.canales);
        if (fuente.tipo === 'productos') {
            const [f] = await this.orders.query(
                `SELECT COUNT(DISTINCT l."productId")::int AS n
                   FROM listing_links l JOIN marketplace_connections c ON c.id = l."connectionId"
                  WHERE c."storeId" = $1 AND l."syncStatus" = 'published' ${canales.length ? 'AND c.marketplace = ANY($2)' : ''}`,
                canales.length ? [storeId, canales] : [storeId],
            );
            return Number(f?.n ?? 0);
        }
        const { desde, hasta } = periodoDe(fuente, dueDate, ahora);
        const parametros: unknown[] = [storeId, [...ESTADOS_QUE_NO_CUENTAN], medianocheDeLima(desde)];
        let filtros = '';
        if (hasta) { parametros.push(new Date(medianocheDeLima(hasta).getTime() + DIA)); filtros += ` AND o."orderDate" < $${parametros.length}`; }
        if (canales.length) { parametros.push(canales); filtros += ` AND o.marketplace = ANY($${parametros.length})`; }
        const [f] = await this.orders.query(
            `SELECT COUNT(*)::int AS pedidos, COALESCE(SUM(COALESCE(o."productsAmount", o."totalAmount")), 0)::float AS importe
               FROM marketplace_orders o
              WHERE o."storeId" = $1 AND o."saleState" <> ALL($2) AND o."orderDate" >= $3${filtros}`,
            parametros,
        );
        return fuente.tipo === 'pedidos' ? Number(f?.pedidos ?? 0) : redondo(Number(f?.importe ?? 0));
    }

    /** Los resultados con su «vamos en» calculado cuando tienen fuente; los demás quedan como se anotaron. */
    async conValores(storeId: string, resultados: readonly ResultadoClave[], dueDate: string | null, ahora = new Date()): Promise<ResultadoEnVivo[]> {
        return Promise.all(resultados.map(async (r): Promise<ResultadoEnVivo> => {
            if (!r.fuente) return { ...r, automatico: false };
            const periodo = r.fuente.tipo === 'ventas' || r.fuente.tipo === 'pedidos' ? periodoDe(r.fuente, dueDate, ahora) : undefined;
            return { ...r, current: await this.valor(storeId, r.fuente, dueDate, ahora), automatico: true, ...(periodo ? { periodo } : {}) };
        }));
    }
}
