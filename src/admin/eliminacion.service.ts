import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RetiroMasivoService } from '../sync/retiro-masivo.service';
import { personasSinOtraTienda, skusEnConflicto } from '../stores/limpieza-de-cuenta';

/** Canales en los que Synkro puede quitar publicaciones. */
const CONTROLABLES = ['mercadolibre', 'falabella', 'ripley', 'woocommerce'];
const NOMBRES: Record<string, string> = { mercadolibre: 'Mercado Libre', falabella: 'Falabella', ripley: 'Ripley', woocommerce: 'WooCommerce', shopify: 'Shopify', yavendio: 'Yavendió' };

export interface PublicacionesDe {
    tienda: string;
    canal: string;
    cuenta: string | null;
    /** «retirable»: Synkro la quita; «importada»: ya era del cliente; «manual»: hay que quitarla en el canal. */
    tipo: 'retirable' | 'importada' | 'manual';
    cantidad: number;
}

export interface VistaDeEliminacion {
    tiendas: { id: string; nombre: string; productos: number; retiro: unknown }[];
    publicaciones: PublicacionesDe[];
    /** Retiros de Falabella que el canal todavía no confirma. */
    retirosPorConfirmar: number;
    cargasEnCurso: number;
    /** No se eliminan: al entrar se les pedirá crear una tienda. */
    quedanSinTienda: { name: string; email: string }[];
    skusEnConflicto: { sku: string; tienda: string }[];
}

type Objetivo = { storeId: string } | { userId: string };

/**
 * Lo previo a eliminar una cuenta o una tienda: ver qué se va, retirar las publicaciones de los canales y no dejar borrar mientras
 * sigan a la venta (si se borran antes, Synkro pierde las credenciales y ya no puede quitarlas).
 */
@Injectable()
export class EliminacionService {
    constructor(private readonly ds: DataSource, private readonly retiro: RetiroMasivoService) { }

    private async tiendasDe(objetivo: Objetivo): Promise<{ id: string; nombre: string }[]> {
        if ('storeId' in objetivo) {
            const filas = await this.ds.query(`SELECT id, name AS nombre FROM stores WHERE id = $1`, [objetivo.storeId]);
            if (!filas.length) throw new NotFoundException('Tienda no encontrada');
            return filas;
        }
        return this.ds.query(`SELECT id, name AS nombre FROM stores WHERE "ownerId" = $1 ORDER BY name`, [objetivo.userId]);
    }

    async vistaPrevia(objetivo: Objetivo, adminId: string): Promise<VistaDeEliminacion> {
        const tiendas = await this.tiendasDe(objetivo);
        const ids = tiendas.map((t) => t.id);
        const userId = 'userId' in objetivo ? objetivo.userId : null;

        const filas: { tienda: string; marketplace: string; cuenta: string | null; conectada: boolean; importado: boolean; cantidad: number }[] = ids.length ? await this.ds.query(
            `SELECT s.name AS tienda, l.marketplace, COALESCE(c.label, c."externalNickname", c."externalUserId") AS cuenta,
                    (c.id IS NOT NULL) AS conectada, (p."importedFrom" IS NOT NULL) AS importado, COUNT(*)::int AS cantidad
               FROM listing_links l
               JOIN products p ON p.id = l."productId"
               JOIN stores s ON s.id = p."storeId"
               LEFT JOIN marketplace_connections c ON c.id = l."connectionId"
              WHERE p."storeId" = ANY($1::uuid[]) AND l."syncStatus" IN ('published', 'paused', 'pending')
              GROUP BY 1, 2, 3, 4, 5
              ORDER BY 1, 2`,
            [ids],
        ) : [];

        const [{ n: productos }] = await this.ds.query(
            `SELECT COUNT(*)::int AS n FROM products WHERE "storeId" = ANY($1::uuid[])`, [ids],
        );
        const porTienda: { id: string; n: number }[] = productos ? await this.ds.query(
            `SELECT "storeId" AS id, COUNT(*)::int AS n FROM products WHERE "storeId" = ANY($1::uuid[]) GROUP BY 1`, [ids],
        ) : [];
        const [{ n: retirosPorConfirmar }] = await this.ds.query(
            `SELECT COUNT(*)::int AS n FROM marketplace_feeds f JOIN marketplace_connections c ON c.id = f."connectionId"
              WHERE c."storeId" = ANY($1::uuid[]) AND f.action = 'ProductRemove' AND f.status IN ('pending', 'processing')`,
            [ids],
        );
        // Una carga que lleva más de un día «en curso» quedó colgada: no debe impedir el borrado para siempre.
        const [{ n: cargasEnCurso }] = await this.ds.query(
            `SELECT COUNT(*)::int AS n FROM bulk_batches
              WHERE status = 'running' AND "createdAt" > now() - interval '1 day' AND ("storeId" = ANY($1::uuid[]) OR "userId" = $2::uuid)`,
            [ids, userId],
        );

        const retiros = await Promise.all(tiendas.map((t) => this.retiro.estado({ userId: adminId, storeId: t.id }).then((r) => r.ultimo).catch(() => null)));

        return {
            tiendas: tiendas.map((t, i) => ({ ...t, productos: porTienda.find((x) => x.id === t.id)?.n ?? 0, retiro: retiros[i] })),
            publicaciones: filas.map((f) => ({
                tienda: f.tienda,
                canal: NOMBRES[f.marketplace] ?? f.marketplace,
                cuenta: f.cuenta,
                tipo: !f.conectada || !CONTROLABLES.includes(f.marketplace) ? 'manual' : f.importado ? 'importada' : 'retirable',
                cantidad: f.cantidad,
            })),
            retirosPorConfirmar,
            cargasEnCurso,
            quedanSinTienda: (await personasSinOtraTienda(this.ds.manager, ids, userId)).map(({ name, email }) => ({ name, email })),
            skusEnConflicto: userId ? await skusEnConflicto(this.ds.manager, userId) : [],
        };
    }

    /** Pide el retiro de las publicaciones de cada tienda (corre en la cola; se sigue desde la vista previa). */
    async retirar(objetivo: Objetivo, adminId: string, incluirImportadas = false): Promise<{ message: string; total: number }> {
        let total = 0;
        const problemas: string[] = [];
        for (const tienda of await this.tiendasDe(objetivo)) {
            const scope = { userId: adminId, storeId: tienda.id };
            const { cuentas } = await this.retiro.vistaPrevia(scope);
            const connectionIds = cuentas.filter((c) => c.controlable).map((c) => c.connectionId);
            if (!connectionIds.length) continue;
            try {
                const r = await this.retiro.iniciar(scope, { accion: 'remove', connectionIds, incluirImportados: incluirImportadas }, tienda.nombre);
                total += r.total;
            } catch (error: any) {
                problemas.push(`${tienda.nombre}: ${error?.message}`);
            }
        }
        if (!total) throw new BadRequestException(problemas.join(' · ') || 'No hay publicaciones que Synkro pueda retirar.');
        return {
            total,
            message: `Retirando ${total} ${total === 1 ? 'publicación' : 'publicaciones'}. Cuando termine podrás eliminar.${problemas.length ? ` No se pudo en: ${problemas.join(' · ')}` : ''}`,
        };
    }

    /**
     * El freno antes de borrar. Con `dejarPublicaciones` la persona acepta que lo que siga publicado se quede en el canal (por ejemplo,
     * si la clave del canal ya no sirve); una carga en curso frena siempre, porque seguiría creando productos.
     */
    async exigirQueSePuedaEliminar(objetivo: Objetivo, adminId: string, dejarPublicaciones = false): Promise<void> {
        const vista = await this.vistaPrevia(objetivo, adminId);
        if (vista.cargasEnCurso) throw new BadRequestException('Hay una carga masiva en curso. Espera a que termine antes de eliminar.');
        if (dejarPublicaciones) return;
        const porRetirar = vista.publicaciones.filter((p) => p.tipo === 'retirable').reduce((s, p) => s + p.cantidad, 0);
        if (porRetirar) {
            throw new BadRequestException(`Todavía hay ${porRetirar} ${porRetirar === 1 ? 'publicación' : 'publicaciones'} en los canales. Retíralas antes de eliminar.`);
        }
        if (vista.retirosPorConfirmar) {
            throw new BadRequestException('Falabella todavía no confirma el retiro de algunas fichas. Espera unos minutos y vuelve a intentarlo.');
        }
    }
}
