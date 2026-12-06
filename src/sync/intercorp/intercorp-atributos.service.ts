import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { MarketplaceCategory } from '../../categories/entities/marketplace-category.entity';
import { MarketplaceConnection } from '../entities/marketplace-connection.entity';
import { SyncService } from '../sync.service';
import { AtributoIntercorp, IntercorpApiService } from './intercorp-api.service';
import { atributosParaLaIa, CategoriaGuardadaIntercorp, firmaDeCategoriaIntercorp, paraGuardarIntercorp, TiendaIntercorp } from './producto-intercorp';

/** Como mucho una revisión en segundo plano cada tanto por categoría: una carga masiva de la misma categoría no repite consultas. */
export const REVISION_INTERCORP_MS = 10 * 60 * 1000;

/**
 * Lo que pide cada categoría de Intercorp (atributos con sus listas de valores y las tiendas donde se vende), guardado en
 * `marketplace_categories.channelData`. La primera vez se consulta a Intercorp y se guarda; las siguientes se usa lo guardado al
 * instante y, en segundo plano, se compara con Intercorp: si cambió, se actualiza (si no, solo se anota la hora de la revisión).
 * SOLO LECTURA contra Intercorp.
 */
@Injectable()
export class IntercorpAtributosService {
    private readonly logger = new Logger('IntercorpAtributos');
    /** Revisiones en curso, para no lanzar dos a la vez de la misma categoría. */
    private readonly enCurso = new Map<string, Promise<CategoriaGuardadaIntercorp | null>>();

    constructor(
        @InjectRepository(MarketplaceCategory) private readonly categorias: Repository<MarketplaceCategory>,
        @InjectRepository(MarketplaceConnection) private readonly conexiones: Repository<MarketplaceConnection>,
        private readonly api: IntercorpApiService,
        private readonly sync: SyncService,
    ) { }

    /** Lo guardado de la categoría (al instante) o, si no hay nada, lo que diga Intercorp ahora. Null si no se pudo conseguir. */
    async obtener(categoryId: string, userId?: string | null): Promise<CategoriaGuardadaIntercorp | null> {
        const guardada = await this.leer(categoryId);
        if (!guardada) return this.revisar(categoryId, userId);
        if (Date.now() - new Date(guardada.revisadaEn).getTime() > REVISION_INTERCORP_MS) {
            void this.revisar(categoryId, userId).catch(() => undefined);
        }
        return guardada;
    }

    /** Las listas de valores de los atributos (por su código `intercorp:<id>`), para darle a la IA los más parecidos al producto. */
    async listas(categoryId: string): Promise<Map<string, string[]>> {
        const guardada = await this.leer(categoryId);
        return new Map((guardada?.atributos ?? [])
            .filter((a) => a.valores.length)
            .map((a) => [`intercorp:${a.id}`, a.valores.map((v) => v.value).filter(Boolean)]));
    }

    private async leer(categoryId: string): Promise<CategoriaGuardadaIntercorp | null> {
        try {
            const filas: { d: CategoriaGuardadaIntercorp | null }[] = await this.categorias.query(
                `SELECT "channelData" AS d FROM marketplace_categories WHERE marketplace = 'intercorp' AND "categoryId" = $1 LIMIT 1`, [categoryId]);
            const d = filas[0]?.d;
            return d && Array.isArray(d.atributos) && d.firma ? d : null;
        } catch (error: any) {
            this.logger.warn(`No se pudo leer lo guardado de la categoría ${categoryId}: ${error?.message}`);
            return null;
        }
    }

    /** Consulta a Intercorp y guarda si cambió. */
    revisar(categoryId: string, userId?: string | null): Promise<CategoriaGuardadaIntercorp | null> {
        const previa = this.enCurso.get(categoryId);
        if (previa) return previa;
        const tarea = this.consultarYGuardar(categoryId, userId).finally(() => this.enCurso.delete(categoryId));
        this.enCurso.set(categoryId, tarea);
        return tarea;
    }

    private async consultarYGuardar(categoryId: string, userId?: string | null): Promise<CategoriaGuardadaIntercorp | null> {
        try {
            // El catálogo es el mismo para todos los vendedores: sirve la cuenta de la persona o cualquiera activa.
            const cuenta =
                (userId ? await this.conexiones.findOne({ where: { marketplace: 'intercorp', status: 'active', owner: { id: userId } } as any }) : null) ??
                (await this.conexiones.findOne({ where: { marketplace: 'intercorp', status: 'active' } as any }));
            if (!cuenta) return this.leer(categoryId);
            const valida = await this.sync.getValidConnectionById(cuenta.id);
            const auth = { site: String((valida.secrets as any)?.email ?? ''), token: valida.accessToken };
            const [atributos, tiendas]: [AtributoIntercorp[], TiendaIntercorp[]] = await Promise.all([
                this.api.atributosDeCategoria(auth, categoryId), this.api.tiendasDeCategoria(auth, categoryId),
            ]);
            const nueva: CategoriaGuardadaIntercorp = {
                atributos: paraGuardarIntercorp(atributos), tiendas, firma: firmaDeCategoriaIntercorp(atributos, tiendas), revisadaEn: new Date().toISOString(),
            };
            const previa = await this.leer(categoryId);
            if (previa?.firma === nueva.firma) {
                await this.categorias.query(
                    `UPDATE marketplace_categories SET "channelData" = jsonb_set("channelData", '{revisadaEn}', to_jsonb($2::text)) WHERE marketplace = 'intercorp' AND "categoryId" = $1`,
                    [categoryId, nueva.revisadaEn]);
                return { ...previa, revisadaEn: nueva.revisadaEn };
            }
            if (previa) this.logger.log(`La categoría ${categoryId} de Intercorp cambió: se actualizan sus atributos guardados.`);
            const actualizadas = await this.categorias.query(
                `UPDATE marketplace_categories SET "channelData" = $2::jsonb, "requiredAttributes" = $3::jsonb, "updatedAt" = now()
                 WHERE marketplace = 'intercorp' AND "categoryId" = $1 RETURNING id`,
                [categoryId, JSON.stringify(nueva), JSON.stringify(atributosParaLaIa(atributos))]);
            // Una categoría que todavía no estaba guardada (las categorías se importan aparte) se guarda sin vector.
            if (!(Array.isArray(actualizadas?.[0]) ? actualizadas[0].length : actualizadas?.length)) {
                await this.categorias.query(
                    `INSERT INTO marketplace_categories (marketplace, "categoryId", name, "labelText", "requiredAttributes", "channelData")
                     VALUES ('intercorp', $1, $1, $1, $3::jsonb, $2::jsonb) ON CONFLICT ON CONSTRAINT "UQ_category_marketplace" DO NOTHING`,
                    [categoryId, JSON.stringify(nueva), JSON.stringify(atributosParaLaIa(atributos))]);
            }
            return nueva;
        } catch (error: any) {
            this.logger.warn(`No se pudo revisar la categoría ${categoryId} en Intercorp: ${error?.message}`);
            // Intercorp no respondió: mejor lo guardado aunque sea de antes que nada.
            return this.leer(categoryId);
        }
    }
}
