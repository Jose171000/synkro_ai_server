import { Injectable, Logger, Optional } from '@nestjs/common';
import { IntercorpApiService } from '../sync/intercorp/intercorp-api.service';
import { IntercorpAtributosService } from '../sync/intercorp/intercorp-atributos.service';
import { atributosParaLaIa } from '../sync/intercorp/producto-intercorp';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { CategoryAttribute, MarketplaceCategory } from '../categories/entities/marketplace-category.entity';
import { MarketplaceValueList } from '../categories/entities/marketplace-value-list.entity';
import { CategorySeederService } from '../categories/category-seeder.service';
import { ATRIBUTOS_DE_SISTEMA, esAtributoDeSistema, limiteDeLongitud } from '../sync/falabella/falabella-fields';
import { MeliApiService } from '../sync/meli/meli-api.service';
import { FalabellaApiService, FalabellaCredentials } from '../sync/falabella/falabella-api.service';
import { SyncService } from '../sync/sync.service';
import { MarketplaceConnection } from '../sync/entities/marketplace-connection.entity';

/** Cuántos atributos opcionales se piden a la IA: más de eso solo infla el prompt. */
const MAX_OPCIONALES = 10;
/** Al pedir «todos» los atributos de Mercado Libre se llega a este número de opcionales. */
const MAX_OPCIONALES_TODOS = 60;
const MAX_OPCIONES = 40;
/** Las listas de Falabella pueden ser largas (materiales, colores…): se guardan completas para poder ajustar el valor a una de ellas. */
const MAX_OPCIONES_FALABELLA = 400;
/** Lo aprendido se vuelve a consultar al canal pasado este tiempo: los canales cambian sus categorías. */
const VIGENCIA_MS = 30 * 24 * 3600 * 1000;
/** Tope del texto que describe una categoría; al llenarse deja de aprender palabras. */
const MAX_LABEL = 500;

/** Datos que la plataforma ya cubre por su cuenta al publicar en Falabella. */
const YA_CUBIERTOS_FALABELLA = ATRIBUTOS_DE_SISTEMA;

/** Atributos de Mercado Libre que se resuelven aparte (marca y modelo ya van en la publicación). */
const YA_CUBIERTOS_MELI = new Set(['BRAND']);

/** Atributos de una categoría de Mercado Libre → lo que entiende el prompt y lo que se guarda. */
export function atributosDeMeli(crudos: any[], maxOpcionales = MAX_OPCIONALES): CategoryAttribute[] {
    const validos = (crudos ?? []).filter((a) => {
        const tags = a?.tags ?? {};
        return a?.id && !YA_CUBIERTOS_MELI.has(a.id) && !tags.hidden && !tags.read_only && !tags.fixed && !tags.inferred;
    });
    const mapear = (a: any): CategoryAttribute => {
        const opciones = Array.isArray(a.values) ? a.values.map((v: any) => v?.name).filter(Boolean).slice(0, MAX_OPCIONES) : [];
        const unidades = Array.isArray(a.allowed_units) ? a.allowed_units.map((u: any) => u?.name).filter(Boolean) : [];
        const maximo = !opciones.length && a.value_type !== 'number' ? Number(a.value_max_length) || 0 : 0;
        const partes = [a.name, a.hint, unidades.length ? `unidades: ${unidades.join('/')}` : null, a.value_type === 'number' ? 'responde SOLO con un número, sin texto ni unidad' : null].filter(Boolean);
        return {
            name: a.id,
            description: partes.join(' — '),
            example: opciones[0] ?? '',
            isRequired: !!a.tags?.required,
            ...(a.value_type ? { valueType: String(a.value_type) } : {}),
            ...(maximo > 0 ? { maxLength: maximo } : {}),
            ...(opciones.length ? { options: opciones } : {}),
        };
    };
    const obligatorios = validos.filter((a) => a.tags?.required).map(mapear);
    const opcionales = validos.filter((a) => !a.tags?.required).map(mapear).slice(0, maxOpcionales);
    return [...obligatorios, ...opcionales];
}

/** Lo que va a la IA: todo lo obligatorio y unos pocos opcionales. */
export function paraLaIa(atributos: CategoryAttribute[]): CategoryAttribute[] {
    return [...atributos.filter((a) => a.isRequired), ...atributos.filter((a) => !a.isRequired).slice(0, MAX_OPCIONALES)];
}

/** Contexto del producto que se está creando: de aquí aprende la categoría. */
export interface ContextoDeProducto {
    titulo?: string;
    palabras?: string[];
}

/**
 * Pregunta a cada canal qué exige una categoría y se lo acuerda.
 *
 * Cada producto que se crea deja la categoría y todos sus atributos (obligatorios
 * o no, con sus valores permitidos) en nuestra base de datos, junto con su vector.
 * Así el catálogo crece solo: la siguiente vez ya no hay que preguntar al canal,
 * y la búsqueda por significado conoce más categorías y más palabras para llegar a ellas.
 */
@Injectable()
export class ChannelAttributesService {
    private readonly logger = new Logger(ChannelAttributesService.name);

    constructor(
        private readonly meli: MeliApiService,
        private readonly falabella: FalabellaApiService,
        private readonly sync: SyncService,
        private readonly seeder: CategorySeederService,
        @InjectRepository(MarketplaceConnection)
        private readonly connections: Repository<MarketplaceConnection>,
        @InjectRepository(MarketplaceCategory)
        private readonly categories: Repository<MarketplaceCategory>,
        @InjectRepository(MarketplaceValueList)
        private readonly valueLists: Repository<MarketplaceValueList>,
        @Optional() private readonly intercorp?: IntercorpApiService,
        @Optional() private readonly intercorpAtributos?: IntercorpAtributosService,
    ) { }

    /** Las listas de valores de una categoría de Intercorp (por código `intercorp:<id>`), ya guardadas. */
    async listasDeIntercorp(categoryId: string): Promise<Map<string, string[]>> {
        return (await this.intercorpAtributos?.listas(categoryId).catch(() => null)) ?? new Map();
    }

    /** Las listas cerradas de valores de Ripley (colores, tipos de producto…) que piden los atributos de una categoría. */
    async listasDeRipley(codigos: string[]): Promise<Map<string, string[]>> {
        const unicos = [...new Set((codigos ?? []).filter(Boolean))];
        if (!unicos.length) return new Map();
        try {
            const filas = await this.valueLists.find({ where: { marketplace: 'ripley', code: In(unicos) } });
            return new Map(filas.map((f) => [f.code, Array.isArray(f.values) ? f.values : []]));
        } catch (error: any) {
            this.logger.warn(`No se pudieron leer las listas de valores de Ripley: ${error?.message}`);
            return new Map();
        }
    }

    /** Credenciales de la cuenta de Falabella de un usuario, si tiene una activa. */
    async credencialesDe(userId: string): Promise<FalabellaCredentials | null> {
        const cuenta = await this.connections.findOne({
            where: { marketplace: 'falabella', owner: { id: userId }, status: 'active' } as any,
        });
        return cuenta ? this.sync.getFalabellaCredentials(cuenta.id) : null;
    }

    /**
     * Categorías de Falabella que podrían servir para unas palabras, buscadas en su árbol en vivo.
     * Sirve cuando todavía no hay categorías guardadas con su vector.
     */
    async candidatasFalabella(creds: FalabellaCredentials, palabras: string[]): Promise<MarketplaceCategory[]> {
        const vistas = new Map<string, MarketplaceCategory>();
        const unicas = [...new Set(palabras.map((p) => p.trim().toLowerCase()).filter((p) => p.length > 3))].slice(0, 6);
        for (const palabra of unicas) {
            try {
                for (const c of await this.falabella.searchCategories(creds, palabra, 8)) {
                    if (!vistas.has(c.id)) vistas.set(c.id, { categoryId: c.id, name: c.path } as MarketplaceCategory);
                }
            } catch (error: any) {
                this.logger.warn(`Búsqueda de categorías de Falabella para «${palabra}»: ${error?.message}`);
            }
        }
        return [...vistas.values()].slice(0, 25);
    }

    /** Falabella aprobó una ficha: la categoría aprende las palabras del producto y la próxima vez llegará antes a ella. */
    async confirmarCategoria(marketplace: string, categoryId: string, contexto: ContextoDeProducto): Promise<void> {
        try {
            const guardada = await this.categories.findOne({ where: { marketplace, categoryId }, select: { id: true, labelText: true } });
            if (guardada) await this.aprenderPalabras(guardada, contexto);
        } catch (error: any) {
            this.logger.warn(`No se pudo confirmar la categoría ${marketplace}/${categoryId}: ${error?.message}`);
        }
    }

    /** Categoría real de Mercado Libre para un título (el predictor oficial). */
    /** Categorías de Mercado Libre que su predictor propone para varias frases, con el camino completo como nombre. */
    async candidatasMeli(frases: string[], max = 8): Promise<MarketplaceCategory[]> {
        const ids: string[] = [];
        for (const frase of [...new Set(frases.map((f) => String(f ?? '').trim()).filter(Boolean))]) {
            const halladas = await this.meli.predictCategories(undefined, frase.slice(0, 60), 3).catch(() => [] as string[]);
            for (const id of halladas) if (!ids.includes(id)) ids.push(id);
            if (ids.length >= max) break;
        }
        return Promise.all(ids.slice(0, max).map(async (categoryId) => {
            const c = await this.meli.getCategory(categoryId).catch(() => null);
            const name = (c?.path_from_root ?? []).map((x) => x.name).join(' › ') || c?.name || categoryId;
            return { categoryId, name, marketplace: 'mercadolibre' } as MarketplaceCategory;
        }));
    }

    async predecirCategoriaMeli(titulo: string): Promise<string | null> {
        try {
            return (await this.meli.predictCategory(undefined, titulo.slice(0, 120))) ?? null;
        } catch (error: any) {
            this.logger.warn(`Categoría de Mercado Libre no disponible: ${error?.message}`);
            return null;
        }
    }

    /**
     * Atributos que pide la categoría, o null si no se pudieron conseguir.
     * Primero lo ya aprendido (si es reciente); si no, se pregunta al canal y se aprende.
     */
    async requisitos(
        marketplace: string,
        categoryId: string,
        userId?: string,
        contexto?: ContextoDeProducto,
        credenciales?: FalabellaCredentials,
        opciones: { todos?: boolean } = {},
    ): Promise<CategoryAttribute[] | null> {
        let guardada: MarketplaceCategory | null = null;
        try {
            guardada = await this.categories.findOne({
                where: { marketplace, categoryId },
                select: { id: true, requiredAttributes: true, labelText: true, updatedAt: true },
            });
        } catch (error: any) {
            this.logger.warn(`No se pudo leer lo aprendido de ${marketplace}/${categoryId}: ${error?.message}`);
        }

        // Intercorp: lo guardado se usa al instante y se compara con Intercorp en segundo plano (IntercorpAtributosService);
        // solo la primera vez de una categoría se espera la consulta.
        if (marketplace === 'intercorp' && this.intercorpAtributos) {
            const datos = await this.intercorpAtributos.obtener(categoryId, userId);
            if (!datos) return null;
            if (guardada) await this.aprenderPalabras(guardada, contexto);
            return this.paraElCanal(marketplace, atributosParaLaIa(datos.atributos) as CategoryAttribute[], opciones.todos);
        }

        const aprendidos = guardada?.requiredAttributes?.length ? guardada.requiredAttributes : null;
        const vigente = !!guardada && !!aprendidos && Date.now() - new Date(guardada.updatedAt).getTime() < VIGENCIA_MS;
        // Lo aprendido antes de guardar las listas completas de Falabella tiene las opciones cortadas en 40: se vuelve a pedir.
        const recortada = (marketplace === 'falabella' && !!aprendidos?.some((x) => x.options?.length === MAX_OPCIONES))
            // Lo aprendido de Mercado Libre antes de guardar el tipo de dato de cada atributo no dice cuáles piden solo un número.
            || (marketplace === 'mercadolibre' && !!aprendidos?.some((x) => x.valueType === undefined));
        // En Falabella las palabras del producto se aprenden solo cuando la ficha es aprobada (confirmarCategoria):
        // si no, una categoría equivocada también aprendería las palabras y repetiría el error.
        const contextoParaAprender = marketplace === 'falabella' ? undefined : contexto;
        if (aprendidos && vigente && !recortada) {
            await this.aprenderPalabras(guardada!, contextoParaAprender);
            return this.paraElCanal(marketplace, aprendidos, opciones.todos);
        }

        const completos = await this.consultarAlCanal(marketplace, categoryId, userId, credenciales);
        if (completos) {
            await this.recordar(marketplace, categoryId, completos, guardada, contextoParaAprender);
            return this.paraElCanal(marketplace, completos, opciones.todos);
        }
        // El canal no respondió: mejor lo aprendido aunque esté viejo que nada.
        return aprendidos ? this.paraElCanal(marketplace, aprendidos, opciones.todos) : null;
    }

    private paraElCanal(marketplace: string, guardados: CategoryAttribute[], todos = false): CategoryAttribute[] {
        const atributos = marketplace === 'falabella'
            ? guardados.map((a) => {
                const maximo = limiteDeLongitud(a, null);
                return maximo ? { ...a, maxLength: maximo } : a;
            })
            : guardados;
        // Falabella rechaza el lote si falta un obligatorio; los opcionales suben la calidad del contenido (hasta 40).
        if (marketplace === 'falabella') {
            return todos
                ? [...atributos.filter((a) => a.isRequired), ...atributos.filter((a) => !a.isRequired).slice(0, 80)]
                : atributos.filter((a) => a.isRequired);
        }
        // Mercado Libre: con `todos` se piden también los opcionales que la categoría admita (suben la calidad de la publicación).
        return todos
            ? [...atributos.filter((a) => a.isRequired), ...atributos.filter((a) => !a.isRequired).slice(0, MAX_OPCIONALES_TODOS)]
            : paraLaIa(atributos);
    }

    /** Todos los atributos de la categoría, tal como los publica el canal. */
    private async consultarAlCanal(marketplace: string, categoryId: string, userId?: string, credenciales?: FalabellaCredentials): Promise<CategoryAttribute[] | null> {
        try {
            if (marketplace === 'mercadolibre') {
                const atributos = atributosDeMeli(await this.meli.getCategoryAttributes(categoryId), Infinity);
                return atributos.length ? atributos : null;
            }
            if (marketplace === 'intercorp' && this.intercorp) {
                // El catálogo es el mismo para todos: sirve la cuenta de la persona o, si no tiene, cualquiera activa.
                const cuenta =
                    (userId ? await this.connections.findOne({ where: { marketplace: 'intercorp', status: 'active', owner: { id: userId } } as any }) : null) ??
                    (await this.connections.findOne({ where: { marketplace: 'intercorp', status: 'active' } as any }));
                if (!cuenta) return null;
                const valida = await this.sync.getValidConnectionById(cuenta.id);
                const auth = { site: String((valida.secrets as any)?.email ?? ''), token: valida.accessToken };
                const lista = atributosParaLaIa(await this.intercorp.atributosDeCategoria(auth, categoryId));
                return lista.length ? (lista as CategoryAttribute[]) : null;
            }
            if (marketplace === 'falabella' && (userId || credenciales)) {
                const creds = credenciales ?? (await this.credencialesDe(userId!));
                if (!creds) return null;
                const atributos = await this.falabella.getCategoryAttributes(creds, categoryId);
                const lista: CategoryAttribute[] = atributos
                    .filter((a) => !esAtributoDeSistema(a))
                    .map((a) => ({
                        name: a.feedName || a.name,
                        description: [a.label || a.name, a.description].filter(Boolean).join(' — '),
                        example: a.options?.[0] ?? '',
                        isRequired: !!a.isMandatory,
                        ...(a.options?.length ? { options: a.options.slice(0, MAX_OPCIONES_FALABELLA) } : {}),
                        ...(!a.options?.length && limiteDeLongitud(a, null) ? { maxLength: limiteDeLongitud(a, null) } : {}),
                    }));
                return lista.length ? lista : null;
            }
        } catch (error: any) {
            this.logger.warn(`Atributos de ${marketplace}/${categoryId} no disponibles: ${error?.message}`);
        }
        return null;
    }

    /** Guarda la categoría y sus atributos en la base de datos vectorial. Nunca interrumpe la creación del producto. */
    private async recordar(
        marketplace: string,
        categoryId: string,
        atributos: CategoryAttribute[],
        existente: MarketplaceCategory | null,
        contexto?: ContextoDeProducto,
    ): Promise<void> {
        try {
            if (existente) {
                await this.categories.update({ id: existente.id }, { requiredAttributes: atributos as any });
                await this.aprenderPalabras(existente, contexto);
                return;
            }
            // Una categoría que no teníamos: se guarda con su ruta completa y su vector.
            if (marketplace !== 'mercadolibre') return; // las de Falabella llegan con su importación
            const info = await this.meli.getCategory(categoryId).catch(() => null);
            const ruta = (info?.path_from_root ?? []).map((n: any) => n?.name).filter(Boolean).join(' ');
            const nombre = info?.name ?? categoryId;
            const labelText = this.unirPalabras(ruta || nombre, contexto);
            const embedding = await this.seeder.generateEmbedding(labelText).catch(() => null);
            await this.categories.save(this.categories.create({
                marketplace, categoryId, name: nombre, labelText,
                requiredAttributes: atributos, embedding: embedding as any,
            }));
            this.logger.log(`Categoría aprendida: ${marketplace}/${categoryId} «${nombre}» con ${atributos.length} atributos.`);
        } catch (error: any) {
            // Típico: dos productos aprendieron la misma categoría a la vez (clave duplicada). No importa.
            this.logger.warn(`No se pudo guardar ${marketplace}/${categoryId}: ${error?.message}`);
        }
    }

    /** Añade al texto de la categoría las palabras con las que la gente llega a ella. */
    private unirPalabras(base: string, contexto?: ContextoDeProducto): string {
        const yaEsta = base.toLowerCase();
        const nuevas = [contexto?.titulo, ...(contexto?.palabras ?? [])]
            .map((p) => (p ?? '').trim().toLowerCase())
            .filter((p, i, a) => p && p.length > 2 && a.indexOf(p) === i && !yaEsta.includes(p));
        return [base, ...nuevas].join(' ').slice(0, MAX_LABEL);
    }

    /** Cada producto enseña palabras nuevas de la categoría; solo se recalcula el vector si hubo algo nuevo. */
    private async aprenderPalabras(categoria: Pick<MarketplaceCategory, 'id' | 'labelText'>, contexto?: ContextoDeProducto): Promise<void> {
        try {
            if (!contexto || !categoria.labelText || categoria.labelText.length >= MAX_LABEL) return;
            const labelText = this.unirPalabras(categoria.labelText, contexto);
            if (labelText === categoria.labelText) return;
            const embedding = await this.seeder.generateEmbedding(labelText);
            await this.categories.save({ id: categoria.id, labelText, embedding } as any);
        } catch (error: any) {
            this.logger.warn(`No se pudieron aprender palabras de la categoría ${categoria.id}: ${error?.message}`);
        }
    }
}
