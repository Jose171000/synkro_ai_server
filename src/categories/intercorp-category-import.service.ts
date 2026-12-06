import { BadRequestException, HttpException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import OpenAI from 'openai';
import { medirUso } from '../ai/uso-ia/uso-ia';
import { MarketplaceCategory } from './entities/marketplace-category.entity';
import { MarketplaceConnection } from '../sync/entities/marketplace-connection.entity';
import { IntercorpApiService } from '../sync/intercorp/intercorp-api.service';
import { EcommerceSyncService } from '../sync/channels/ecommerce-sync.service';
import { SyncService } from '../sync/sync.service';

/**
 * Trae el árbol de categorías de Intercorp (Plaza Vea, Oechsle, Promart…) a nuestra base, como se hizo con Falabella y Ripley: cada
 * categoría final activa con su ruta y su vector, para que la IA la encuentre. Los atributos de cada categoría NO se traen aquí (serían
 * más de mil consultas): se piden la primera vez que se necesitan y se guardan (ChannelAttributesService.requisitos).
 * SOLO LECTURA contra Intercorp.
 */
const EMBEDDING_BATCH = 100;
const SAVE_BATCH = 200;

export function textoDeCategoriaIntercorp(namePath: string): string {
    const partes = String(namePath ?? '').split('/').map((p) => p.trim()).filter(Boolean);
    return `${partes.join(' > ')}. ${partes[partes.length - 1] ?? ''}`.trim();
}

@Injectable()
export class IntercorpCategoryImportService implements OnApplicationBootstrap {
    private readonly logger = new Logger('IntercorpCategorías');
    private readonly openai: OpenAI;
    private importando = false;

    constructor(
        @InjectRepository(MarketplaceCategory) private readonly categoryRepository: Repository<MarketplaceCategory>,
        @InjectRepository(MarketplaceConnection) private readonly connections: Repository<MarketplaceConnection>,
        private readonly api: IntercorpApiService,
        private readonly ecommerce: EcommerceSyncService,
        private readonly sync: SyncService,
    ) {
        this.openai = medirUso(new OpenAI({ apiKey: process.env.OPENAI_API_KEY }), 'openai');
    }

    /**
     * Al arrancar: si hay una cuenta de Intercorp conectada y faltan categorías (o sus vectores), se traen en segundo plano, sin esperar
     * a que la IA las necesite. Si no hay cuenta, no hace nada.
     */
    onApplicationBootstrap(): void {
        if (process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID) return;
        const espera = setTimeout(() => void this.asegurarImportadas(null), 60_000);
        espera.unref?.();
    }

    /**
     * La primera vez que la IA necesita categorías de Intercorp y no hay ninguna guardada, las trae (unos segundos de lectura y un
     * minuto de vectores). Si ya hay, no hace nada. Nunca lanza: sin categorías la IA simplemente no elige una.
     */
    async asegurarImportadas(userId: string | null): Promise<void> {
        try {
            const [{ n, sin }] = await this.categoryRepository.query(
                `SELECT COUNT(embedding)::int AS n, (COUNT(*) - COUNT(embedding))::int AS sin FROM marketplace_categories WHERE marketplace = 'intercorp'`,
            );
            if (this.importando) return;
            // Sin ninguna con vector, se espera (la IA no tendría dónde buscar). Si solo faltan algunas (una importación que se cortó),
            // se completan en segundo plano: la búsqueda ya funciona con las demás.
            if (n === 0) {
                const [{ cuentas }] = await this.categoryRepository.query(`SELECT COUNT(*)::int AS cuentas FROM marketplace_connections WHERE marketplace = 'intercorp' AND status = 'active'`);
                if (!cuentas) return;
                this.logger.log('No hay categorías de Intercorp guardadas: se traen ahora.');
                await this.importar(userId);
            }
            else if (sin > 0) void this.importar(userId).catch((e) => this.logger.warn(`No se completaron los vectores de Intercorp: ${e?.message}`));
        } catch (error: any) {
            this.logger.warn(`No se pudieron traer las categorías de Intercorp: ${error?.message}`);
        }
    }

    async importar(userId: string | null) {
        if (this.importando) throw new BadRequestException('Ya hay una importación de categorías de Intercorp en curso.');
        this.importando = true;
        try {
            // El árbol es el mismo para todos los vendedores: sirve la cuenta del usuario o cualquiera activa.
            const cuenta =
                (userId ? await this.connections.findOne({ where: { marketplace: 'intercorp', status: 'active', owner: { id: userId } } as any }) : null) ??
                (await this.connections.findOne({ where: { marketplace: 'intercorp', status: 'active' } as any }));
            if (!cuenta) throw new BadRequestException('No hay ninguna cuenta de Intercorp conectada para traer sus categorías.');
            const valida = await this.sync.getValidConnectionById(cuenta.id);
            const hojas = await this.api.categorias(this.ecommerce.authOf(valida));
            if (!hojas.length) throw new BadRequestException('Intercorp no devolvió ninguna categoría.');
            this.logger.log(`Intercorp devolvió ${hojas.length} categorías activas.`);

            const existentes: { id: string; categoryId: string; tiene: boolean }[] = await this.categoryRepository.query(
                `SELECT id, "categoryId", (embedding IS NOT NULL) AS tiene FROM marketplace_categories WHERE marketplace = 'intercorp'`,
            );
            const previas = new Map(existentes.map((c) => [c.categoryId, c.id]));
            let nuevas = 0, actualizadas = 0;
            for (let i = 0; i < hojas.length; i += SAVE_BATCH) {
                const lote = hojas.slice(i, i + SAVE_BATCH).map((h) => {
                    const previa = previas.get(h.id);
                    if (previa) actualizadas++; else nuevas++;
                    // Los atributos ya aprendidos de una categoría no se borran al repetir la importación.
                    return { ...(previa ? { id: previa } : {}), marketplace: 'intercorp', categoryId: h.id, name: h.namePath || h.name, labelText: textoDeCategoriaIntercorp(h.namePath || h.name) };
                });
                await this.categoryRepository.save(lote as any);
            }

            const conVector = new Set(existentes.filter((c) => c.tiene).map((c) => c.categoryId));
            const pendientes = hojas.filter((h) => !conVector.has(h.id));
            let vectoresGenerados = 0;
            let aviso: string | null = null;
            try {
                const ids: { id: string; categoryId: string }[] = await this.categoryRepository.query(
                    `SELECT id, "categoryId" FROM marketplace_categories WHERE marketplace = 'intercorp'`,
                );
                const idDe = new Map(ids.map((c) => [c.categoryId, c.id]));
                for (let i = 0; i < pendientes.length; i += EMBEDDING_BATCH) {
                    const lote = pendientes.slice(i, i + EMBEDDING_BATCH);
                    const respuesta = await this.openai.embeddings.create({ model: 'text-embedding-3-small', input: lote.map((h) => textoDeCategoriaIntercorp(h.namePath || h.name)) });
                    const vectores = [...respuesta.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
                    await this.categoryRepository.query(
                        `UPDATE marketplace_categories AS c SET embedding = v.e FROM (SELECT unnest($1::uuid[]) AS id, unnest($2::text[]) AS e) AS v WHERE c.id = v.id`,
                        [lote.map((h) => idDe.get(h.id)), vectores.map((v) => `[${v.join(',')}]`)],
                    );
                    vectoresGenerados += lote.length;
                }
            } catch (error: any) {
                aviso = `Las categorías quedaron guardadas, pero faltan los vectores de la búsqueda (${String(error?.message ?? error).slice(0, 160)}). Repite la importación cuando se resuelva.`;
                this.logger.warn(aviso);
            }
            this.logger.log(`Categorías de Intercorp listas: ${hojas.length} (${nuevas} nuevas, ${actualizadas} actualizadas), ${vectoresGenerados}/${pendientes.length} vectores.`);
            return { categorias: hojas.length, nuevas, actualizadas, vectoresGenerados, vectoresPendientes: pendientes.length - vectoresGenerados, aviso };
        } catch (error: any) {
            if (error instanceof HttpException) throw error;
            this.logger.error(`La importación de Intercorp falló: ${error?.message}`, error?.stack);
            throw new BadRequestException(`La importación de categorías de Intercorp falló: ${String(error?.message ?? error).slice(0, 300)}`);
        } finally {
            this.importando = false;
        }
    }
}
