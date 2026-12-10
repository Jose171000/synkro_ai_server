import { datosParaRegenerar, descripcionParaLaIA } from '../ai/entrada-para-regenerar';
import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { soloLoVacio } from './solo-vacio';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { Product } from './entities/product.entity';
import { ProductImage } from './entities/product-image.entity';
import { CreateProductDto } from './dto/create-product.dto';
import { CreateProductWithAiDto } from './dto/create-product-with-ai.dto';
import { QueryProductsDto } from './dto/query-products.dto';
import { ExportQueryDto } from '../export/dto/export-query.dto';
import { AiService } from 'src/ai/ai.service';
import { SkuGeneratorService } from './sku-generator.service';
import { LimpiezaDeFotos, fotosBorrables } from '../upload/limpieza-de-fotos';
import { ListingLink } from '../sync/entities/listing-link.entity';
import { combinarAtributos } from '../ai/combinar-atributos';
import { datosConocidos } from '../ai/datos-conocidos';
import { categoriasDeConsenso, categoriasElegidas, fusionarCategorias } from '../ai/categorias-elegidas';
import { fotosParaIA } from './fotos-para-ia';
import { EjeParaIA } from '../ai/ejes-de-variacion';
import { ProductGroup } from './entities/product-group.entity';
import { MAX_IMAGES } from '../ai/product-vision.service';
import { RipleyMarcasService } from '../sync/ripley/ripley-marcas.service';
import { huellaDeFotos } from '../ai/vision-fotos';
import { CampoGeneral, marcarComoIA } from '../sync/origen-de-datos';
import { sinOpcionesDeVariantes } from './titulos-de-variante';
import { upcDelProducto } from './upc';

/**
 * Dónde debe ser único un SKU: dentro de una tienda. Un producto que todavía no tiene tienda (los de antes de las tiendas)
 * compite solo con los demás sin tienda de su dueño.
 */
export interface SkuScope {
    userId: string;
    storeId?: string | null;
}

@Injectable()
export class ProductsService {
    constructor(
        @InjectRepository(Product)
        private productRepository: Repository<Product>,
        private aiService: AiService,
        private skuGenerator: SkuGeneratorService,
        @Optional() private readonly ripleyMarcas?: RipleyMarcasService,
        @Optional() private readonly limpiezaDeFotos?: LimpiezaDeFotos,
        @Optional() @InjectRepository(ProductGroup) private readonly grupos?: Repository<ProductGroup>,
    ) { }

    async create(createProductDto: CreateProductDto, userId: string, storeId?: string | null) {
        const { images = [], ...productDetails } = createProductDto;
        productDetails.sku = (productDetails.sku ?? '').trim();
        // Sin SKU escrito, se genera uno con el formato de la tienda.
        if (!productDetails.sku) productDetails.sku = (await this.skuGenerator.siguientes({ userId, storeId }))[0];

        // Cada SKU es único dentro de la tienda: ni repetido ni con otra combinación de mayúsculas o espacios
        await this.assertSkuLibre(productDetails.sku, { userId, storeId });

        const product = this.productRepository.create({
            ...productDetails,
            owner: { id: userId },
            ...(storeId ? { store: { id: storeId } } : {}),
            images: images.map(url => this.productRepository.manager.create(ProductImage, { url }))
        });
        return this.guardar(product, productDetails.sku);
    }

    /**
     * Guarda un producto. Si la base de datos rechaza el SKU por repetido (dos cargas a la vez pasaron el control previo),
     * se traduce a un mensaje claro: la unicidad real la garantiza un índice de la base.
     */
    private async guardar(product: Product, sku: string): Promise<Product> {
        try {
            return await this.productRepository.save(product);
        } catch (error: any) {
            if (error?.code === '23505' && /sku/i.test(String(error?.constraint ?? error?.detail ?? ''))) {
                throw new ConflictException(`El SKU "${sku}" ya está en uso en esta tienda. Cada producto necesita un SKU distinto.`);
            }
            throw error;
        }
    }

    /** Normaliza lo que llegue como ámbito: un id de usuario suelto (llamadas antiguas) o el ámbito completo. */
    private ambitoDe(scope: string | SkuScope): SkuScope {
        return typeof scope === 'string' ? { userId: scope, storeId: null } : scope;
    }

    /** Limita una consulta a los productos del mismo ámbito de unicidad que el SKU. */
    private enElAmbito(qb: any, scope: SkuScope) {
        if (scope.storeId) return qb.where('p."storeId" = :storeId', { storeId: scope.storeId });
        return qb.where('p."ownerId" = :userId', { userId: scope.userId }).andWhere('p."storeId" IS NULL');
    }

    /** Los grupos de variantes de la tienda cuyo código (el que van a los canales como ParentSku / variant_id) está entre estos. */
    private async gruposConCodigo(scope: SkuScope, claves: string[]): Promise<{ parentSku: string; name: string }[]> {
        if (!this.grupos || !claves.length) return [];
        const qb = this.grupos.createQueryBuilder('g');
        if (scope.storeId) qb.where('g."storeId" = :storeId', { storeId: scope.storeId });
        else qb.where('g."ownerId" = :userId', { userId: scope.userId }).andWhere('g."storeId" IS NULL');
        return qb.andWhere('LOWER(TRIM(g."parentSku")) IN (:...claves)', { claves }).getMany();
    }

    /** El SKU identifica al producto en todos los canales: «abc-1» y «ABC-1 » son el mismo. */
    async assertSkuLibre(sku: string, scope: string | SkuScope, exceptId?: string): Promise<void> {
        const existing = await this.enElAmbito(this.productRepository.createQueryBuilder('p'), this.ambitoDe(scope))
            .andWhere('LOWER(TRIM(p.sku)) = LOWER(TRIM(:sku))', { sku })
            .andWhere(exceptId ? 'p.id <> :exceptId' : '1=1', { exceptId })
            .getOne();
        if (existing) {
            throw new ConflictException(
                `El SKU "${sku}" ya está en uso por el producto "${existing.name}" de esta tienda. Cada producto necesita un SKU distinto.`,
            );
        }
        // El código de un grupo de variantes viaja a los canales como identificador de la familia: un producto con ese mismo código se mezclaría con ella.
        const [grupo] = await this.gruposConCodigo(this.ambitoDe(scope), [sku.trim().toLowerCase()]);
        if (grupo) {
            throw new ConflictException(
                `El SKU "${sku}" ya es el código del grupo de variantes "${grupo.name}" de esta tienda. Cada producto necesita un SKU distinto.`,
            );
        }
    }

    /** De una lista de SKUs, cuáles ya existen en la tienda (en minúsculas y sin espacios). */
    async skusExistentes(scope: string | SkuScope, skus: string[]): Promise<Set<string>> {
        const claves = [...new Set(skus.map((s) => s.trim().toLowerCase()).filter(Boolean))];
        if (!claves.length) return new Set();
        const filas: { sku: string }[] = await this.enElAmbito(this.productRepository.createQueryBuilder('p').select('LOWER(TRIM(p.sku))', 'sku'), this.ambitoDe(scope))
            .andWhere('LOWER(TRIM(p.sku)) IN (:...claves)', { claves })
            .getRawMany();
        const deGrupos = await this.gruposConCodigo(this.ambitoDe(scope), claves);
        return new Set([...filas.map((f) => f.sku), ...deGrupos.map((g) => g.parentSku.trim().toLowerCase())]);
    }

    /** El producto de una tienda por su SKU (sin importar mayúsculas ni espacios); null si no existe. */
    async findBySku(scope: string | SkuScope, sku: string): Promise<Product | null> {
        return this.enElAmbito(this.productRepository.createQueryBuilder('p').leftJoinAndSelect('p.images', 'image'), this.ambitoDe(scope))
            .andWhere('LOWER(TRIM(p.sku)) = LOWER(TRIM(:sku))', { sku })
            .getOne();
    }

    /**
     * Los productos de la tienda activa (y los antiguos que aún no tienen tienda y son del usuario). Así quien trabaja en
     * una tienda ve sus productos aunque los haya creado otra persona del equipo, y no ve los de otras tiendas.
     */
    private enLaTienda(qb: any, scope: SkuScope) {
        if (!scope.storeId) return qb.where('product.ownerId = :userId', { userId: scope.userId });
        return qb.where('(product.storeId = :storeId OR (product.storeId IS NULL AND product.ownerId = :userId))', { storeId: scope.storeId, userId: scope.userId });
    }

    /**
     * Condiciones de lo que falta o falla en un producto, para filtrar y contar con la misma regla. `{p}` es el alias del
     * producto: así la misma condición se aplica al producto de la fila o a cualquiera de las variantes de su grupo.
     */
    private static readonly SIN_CATEGORIA = `COALESCE(NULLIF({p}."marketplaceIds"->>'falabella_category_id', ''), NULLIF({p}."marketplaceIds"->>'mercadolibre_category_id', ''), NULLIF({p}."aiAttributes"->>'mercadolibre_category_id', ''), NULLIF(TRIM({p}.category), '')) IS NULL`;
    private static readonly SIN_PUBLICAR = `NOT EXISTS (SELECT 1 FROM listing_links l WHERE l."productId" = {p}.id AND l."syncStatus" IN ('published', 'pending', 'paused'))`;
    private static readonly CON_ERROR = `EXISTS (SELECT 1 FROM listing_links l WHERE l."productId" = {p}.id AND l."syncStatus" = 'error')`;
    /** El producto tiene una publicación real en ese canal (no una que se quitó). Es lo que filtra «Todos los canales». */
    private static readonly EN_CANAL = `EXISTS (SELECT 1 FROM listing_links l WHERE l."productId" = {p}.id AND l.marketplace = :mp AND l."syncStatus" <> 'removed')`;
    /** Sin ninguna foto cargada en Synkro: ningún canal puede mostrar lo que nunca recibió. */
    private static readonly SIN_FOTOS = `NOT EXISTS (SELECT 1 FROM product_images i WHERE i."productId" = {p}.id)`;
    /** Falabella rechazó la ficha por sus imágenes («Images Missing»): es lo único a lo que se le reenvían las fotos. */
    private static readonly FALTA_IMAGEN = `EXISTS (SELECT 1 FROM listing_links l WHERE l."productId" = {p}.id AND l.marketplace = 'falabella' AND l."syncStatus" = 'error' AND l."lastError" ILIKE '%image%')`;
    private static readonly INCOMPLETO = `(NOT EXISTS (SELECT 1 FROM product_images i WHERE i."productId" = {p}.id) OR {p}.price IS NULL OR COALESCE(TRIM({p}.description), '') = '' OR ${ProductsService.SIN_CATEGORIA})`;

    /**
     * Un grupo de variantes cuenta como UNA fila de la lista: la de su primera variante. Los productos sin grupo son una
     * fila cada uno. Las variantes de un grupo se piden aparte (con `groupId`) al desplegarlo.
     */
    private static readonly UNA_FILA_POR_GRUPO = `(product."groupId" IS NULL OR product.id = (SELECT g.id FROM products g WHERE g."groupId" = product."groupId" ORDER BY g."createdAt" ASC, g.id ASC LIMIT 1))`;

    /** La condición vale para la fila o para cualquiera de las variantes de su grupo (así buscar «rojo» encuentra el grupo). */
    private conVariantes(plantilla: string): string {
        const en = (alias: string) => plantilla.split('{p}').join(alias);
        return `(${en('product')} OR (product."groupId" IS NOT NULL AND EXISTS (SELECT 1 FROM products s WHERE s."groupId" = product."groupId" AND ${en('s')})))`;
    }

    private filtroDeEstado(estado?: string): string | null {
        switch (estado) {
            case 'sin-categoria': return this.conVariantes(ProductsService.SIN_CATEGORIA);
            case 'sin-publicar': return this.conVariantes(ProductsService.SIN_PUBLICAR);
            case 'con-error': return this.conVariantes(ProductsService.CON_ERROR);
            case 'incompletos': return this.conVariantes(ProductsService.INCOMPLETO);
            case 'sin-fotos': return this.conVariantes(ProductsService.SIN_FOTOS);
            case 'falta-imagen': return this.conVariantes(ProductsService.FALTA_IMAGEN);
            default: return null;
        }
    }

    /** Cuántos productos (un grupo cuenta como uno) hay en cada situación, con las mismas reglas que los filtros. */
    async resumen(scope: SkuScope) {
        const fila = await this.enLaTienda(this.productRepository.createQueryBuilder('product'), scope)
            .andWhere(ProductsService.UNA_FILA_POR_GRUPO)
            .select('COUNT(*)', 'total')
            .addSelect(`COUNT(*) FILTER (WHERE ${this.filtroDeEstado('sin-categoria')})`, 'sinCategoria')
            .addSelect(`COUNT(*) FILTER (WHERE ${this.filtroDeEstado('sin-publicar')})`, 'sinPublicar')
            .addSelect(`COUNT(*) FILTER (WHERE ${this.filtroDeEstado('con-error')})`, 'conError')
            .addSelect(`COUNT(*) FILTER (WHERE ${this.filtroDeEstado('incompletos')})`, 'incompletos')
            .addSelect(`COUNT(*) FILTER (WHERE ${this.filtroDeEstado('sin-fotos')})`, 'sinFotos')
            .addSelect(`COUNT(*) FILTER (WHERE ${this.filtroDeEstado('falta-imagen')})`, 'faltaImagen')
            .getRawOne();
        const n = (v: any) => Number(v ?? 0);
        return { total: n(fila?.total), sinCategoria: n(fila?.sinCategoria), sinPublicar: n(fila?.sinPublicar), conError: n(fila?.conError), incompletos: n(fila?.incompletos), sinFotos: n(fila?.sinFotos), faltaImagen: n(fila?.faltaImagen) };
    }

    async findAll(scope: SkuScope, query: QueryProductsDto) {
        const {
            page = 1, limit = 20,
            search, marketplace, category, subCategory,
            minPrice, maxPrice, inStock, estado, groupId,
            sortBy = 'createdAt', order = 'desc',
        } = query;

        // Whitelist sortBy to prevent SQL injection via column name
        const allowedSortFields: Record<string, string> = {
            createdAt: 'product.createdAt',
            name:      'product.name',
            price:     'product.price',
            stock:     'product.stock',
            sku:       'product.sku',
        };
        const sortColumn = allowedSortFields[sortBy] ?? 'product.createdAt';

        const qb = this.enLaTienda(this.productRepository.createQueryBuilder('product').leftJoinAndSelect('product.images', 'image').leftJoinAndSelect('product.group', 'grp'), scope)
            .orderBy(sortColumn, order.toUpperCase() as 'ASC' | 'DESC')
            .skip((page - 1) * limit)
            .take(limit);

        // Con groupId se piden las variantes de un grupo; sin él, un grupo es una sola fila.
        if (groupId) qb.andWhere('product."groupId" = :groupId', { groupId });
        else qb.andWhere(ProductsService.UNA_FILA_POR_GRUPO);

        const condicionDeEstado = this.filtroDeEstado(estado);
        if (condicionDeEstado) qb.andWhere(condicionDeEstado);

        // Full-text search across name, SKU and description
        if (search) {
            qb.andWhere(
                this.conVariantes('({p}.name ILIKE :q OR {p}.sku ILIKE :q OR {p}.description ILIKE :q)'),
                { q: `%${search}%` },
            );
        }

        // Marketplace filter — targetMarketplaces is a JSON/text[] column
        // Por las publicaciones reales de cada canal (también las de las variantes de un grupo), no por los canales de destino.
        if (marketplace) qb.andWhere(this.conVariantes(ProductsService.EN_CANAL), { mp: marketplace.toLowerCase() });

        if (category) {
            qb.andWhere('product.category ILIKE :category', { category: `%${category}%` });
        }

        if (subCategory) {
            qb.andWhere('product.subCategory ILIKE :subCategory', { subCategory: `%${subCategory}%` });
        }

        if (minPrice !== undefined) {
            qb.andWhere('product.price >= :minPrice', { minPrice });
        }

        if (maxPrice !== undefined) {
            qb.andWhere('product.price <= :maxPrice', { maxPrice });
        }

        if (inStock) {
            qb.andWhere(this.conVariantes('{p}.stock > 0'));
        }

        const [filas, total] = await qb.getManyAndCount();
        const data = await this.conResumenDeGrupo(filas);

        return {
            data,
            meta: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
                hasNextPage:     page < Math.ceil(total / limit),
                hasPreviousPage: page > 1,
            },
        };
    }

    /** A cada fila que es un grupo le añade el resumen de sus variantes: cuántas son, rango de precio, stock total y sus ids. */
    private async conResumenDeGrupo(filas: Product[]) {
        const grupos = [...new Set(filas.map((f) => f.group?.id).filter((x): x is string => !!x))];
        if (!grupos.length) return filas.map((f) => ({ ...f, groupSummary: null as null }));
        const resumen: { groupId: string; n: string; pmin: string | null; pmax: string | null; stock: string | null; ids: string[] }[] = await this.productRepository.query(
            `SELECT s."groupId" AS "groupId", COUNT(*) AS n, MIN(s.price) AS pmin, MAX(s.price) AS pmax, SUM(s.stock) AS stock, ARRAY_AGG(s.id ORDER BY s."createdAt", s.id) AS ids
               FROM products s WHERE s."groupId" = ANY($1) GROUP BY s."groupId"`,
            [grupos],
        );
        const porGrupo = new Map(resumen.map((r) => [r.groupId, r]));
        return filas.map((f) => {
            const r = f.group ? porGrupo.get(f.group.id) : undefined;
            return {
                ...f,
                groupSummary: r
                    ? { variantCount: Number(r.n), priceMin: r.pmin != null ? Number(r.pmin) : null, priceMax: r.pmax != null ? Number(r.pmax) : null, stockTotal: Number(r.stock ?? 0), variantIds: r.ids }
                    : null,
            };
        });
    }

    /**
     * Un producto de la tienda activa, lo haya creado quien lo haya creado: el acceso es de la tienda, no de quien lo subió
     * (el permiso ya se comprobó en la ruta). Los productos anteriores a las tiendas, sin tienda, solo los ve su dueño.
     * Sin tienda en la petición (llamadas internas) se mantiene la regla de antes: solo el dueño.
     */
    private async buscarProducto(id: string, userId: string, storeId?: string | null, relations?: { owner?: boolean; store?: boolean }) {
        const donde = storeId
            ? [{ id, store: { id: storeId } }, { id, store: IsNull(), owner: { id: userId } }]
            : { id, owner: { id: userId } };
        const product = await this.productRepository.findOne({ where: donde as any, ...(relations ? { relations } : {}) });
        if (!product) throw new NotFoundException('Producto no encontrado');
        return product;
    }

    async findOne(id: string, userId: string, storeId?: string | null) {
        return this.buscarProducto(id, userId, storeId);
    }

    /**
     * Lo que la IA debe analizar de un producto: si se pidió para un grupo de variantes, el nombre del grupo, UNA foto de cada
     * variante (hasta el límite del análisis, sin repetir) y todos sus ejes con sus valores; si no, el producto tal cual.
     */
    private async contextoDeGrupo(product: Product, alGrupo?: boolean): Promise<{ grupo: ProductGroup | null; fotos: string[]; ejes: EjeParaIA[] | undefined; nombre: string }> {
        const suelto = { grupo: null, fotos: (product.images ?? []).map((i) => i.url).filter(Boolean), ejes: undefined, nombre: product.name };
        if (!alGrupo) return suelto;
        const conGrupo = await this.productRepository.findOne({ where: { id: product.id }, relations: { group: true } });
        const grupo = conGrupo?.group ?? null;
        if (!grupo) return suelto;
        const variantes = await this.productRepository.find({ where: { group: { id: grupo.id } }, order: { createdAt: 'ASC' } });
        return { grupo, fotos: fotosParaIA(variantes, MAX_IMAGES), ejes: grupo.axes?.length ? grupo.axes : undefined, nombre: grupo.name || product.name };
    }

    /**
     * «Llenar atributos» de Ripley: con la categoría que la persona ya eligió, la IA completa SOLO los atributos que están vacíos.
     * No cambia la categoría, no pisa lo ya escrito y no toca el contenido. Si se pide para un grupo de variantes, analiza la
     * información general, una foto de cada variante (hasta el límite del análisis) y todos los ejes. No guarda nada: devuelve los
     * valores para que la pantalla los muestre y la persona los guarde.
     */
    async rellenarAtributosDeRipley(productId: string, userId: string, entrada: { categoryId: string; actuales?: Record<string, string>; alGrupo?: boolean }, storeId?: string | null) {
        const product = await this.buscarProducto(productId, userId, storeId, { owner: true });
        const attrs = ((product.aiAttributes as any) || {}) as Record<string, any>;
        const { grupo, fotos, ejes, nombre } = await this.contextoDeGrupo(product, entrada.alGrupo);

        return this.aiService.rellenarAtributosDeRipley({
            nombre,
            descripcion: descripcionParaLaIA(product) || product.name,
            categoryId: entrada.categoryId,
            actuales: entrada.actuales ?? {},
            fotos,
            // Un grupo se analiza con las fotos de todas sus variantes; un producto suelto reutiliza lo que ya se vio en sus fotos.
            visionGuardada: grupo ? undefined : attrs.vision,
            userId: product.owner?.id ?? userId,
            ejes,
            datos: datosConocidos(attrs, {
                'Ancho del paquete (cm)': product.packageWidth, 'Largo del paquete (cm)': product.packageLength,
                'Alto del paquete (cm)': product.packageHeight, 'Peso del paquete (kg)': product.packageWeight,
            }),
            textoCliente: product.description,
            medidas: [product.packageWidth, product.packageLength, product.packageHeight].every((v) => v != null)
                ? `${product.packageWidth} x ${product.packageLength} x ${product.packageHeight} cm, ${product.packageWeight ?? '?'} kg` : undefined,
            marca: attrs.ripley?.brand ?? attrs.brand,
            color: attrs.color,
        });
    }

    /**
     * Prepara un producto para Ripley: la IA elige su categoría de Ripley (verificada), la redacta con las reglas de Ripley y rellena
     * los atributos de esa categoría llevando cada valor a las listas cerradas del canal. Lo que no se pueda deducir sale en
     * `faltantes` (es lo único que hay que completar a mano).
     *
     * Con `guardar: false` (por defecto) es una VISTA PREVIA: no se cambia nada del producto ni se toca Ripley. Con `guardar: true`
     * el resultado se anota en el producto (atributos y contenido de Ripley aparte, sin pisar el título ni la descripción de los
     * demás canales ni lo que ya tuviera escrito); tampoco se envía nada a Ripley.
     */
    /**
     * Preparar un producto para Intercorp con IA: elige la categoría de Intercorp, redacta el título con sus reglas, la marca y los
     * atributos de esa categoría. La descripción es la ficha HTML general (la que ya tiene o una nueva). Se guarda aparte
     * (aiAttributes.intercorp / intercorp_attributes y marketplaceIds.intercorp_category_id) sin pisar lo de otros canales ni lo que ya
     * tuviera de Intercorp. Nunca envía nada a Intercorp.
     */
    async prepararParaIntercorp(productId: string, userId: string, storeId?: string | null) {
        const product = await this.buscarProducto(productId, userId, storeId, { owner: true });
        const conFotos = await this.productRepository.findOne({ where: { id: product.id }, relations: { images: true } });
        const previos: Record<string, any> = { ...((product.aiAttributes as any) || {}) };
        const aiContent: any = await this.aiService.generateProductContent({
            name: product.name,
            description: descripcionParaLaIA(product),
            category: product.category,
            subcategory: product.subCategory,
            targetMarketplaces: ['intercorp'],
            tone: 'professional',
            imageUrls: (conFotos?.images ?? []).map((i) => i.url).filter(Boolean).slice(0, 4),
            userId: product.owner?.id ?? userId,
            datosConocidos: datosConocidos(previos, {
                'Ancho del paquete (cm)': product.packageWidth, 'Largo del paquete (cm)': product.packageLength,
                'Alto del paquete (cm)': product.packageHeight, 'Peso del paquete (kg)': product.packageWeight,
            }),
            htmlExistente: String(previos.descriptionHtml ?? '').trim() || null,
            categoriasElegidas: Object.fromEntries(Object.entries(categoriasElegidas(product.marketplaceIds as any)).filter(([canal]) => canal === 'intercorp')),
        });
        const intercorp = aiContent?.generatedListings?.intercorp ?? {};
        const completos = (obj: any): Record<string, any> =>
            Object.fromEntries(Object.entries(obj ?? {}).filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== ''));
        const atributos = completos(intercorp.attributes);
        const contenido = completos({ name: intercorp.name, brand: intercorp.brand });
        const html = String(aiContent?.htmlDescription ?? '').trim();
        const categoriaId: string | null = aiContent?.categorizedAs?.intercorp_category_id ?? null;

        // Lo que el producto ya tenía de Intercorp manda: la IA solo rellena lo vacío.
        product.aiAttributes = {
            ...previos,
            ...(html && !String(previos.descriptionHtml ?? '').trim() ? { descriptionHtml: html } : {}),
            intercorp_attributes: { ...atributos, ...completos(previos.intercorp_attributes) },
            intercorp: { ...contenido, ...completos(previos.intercorp) },
        } as any;
        const ids: Record<string, any> = { ...((product.marketplaceIds as any) || {}) };
        if (categoriaId && !String(ids.intercorp_category_id ?? '').trim()) ids.intercorp_category_id = categoriaId;
        product.marketplaceIds = ids as any;
        await this.productRepository.save(product);
        return {
            guardado: true,
            categoriaId: ids.intercorp_category_id ?? null,
            contenido: (product.aiAttributes as any).intercorp,
            atributos: (product.aiAttributes as any).intercorp_attributes,
            faltantes: aiContent?.missingAttributes?.intercorp ?? [],
        };
    }

    async prepararParaRipley(productId: string, userId: string, opciones: { guardar?: boolean; alGrupo?: boolean } = {}, storeId?: string | null) {
        const product = await this.buscarProducto(productId, userId, storeId, { owner: true });
        // Un grupo de variantes se analiza completo: información general, una foto de cada variante (hasta el límite) y todos los ejes.
        const { fotos, ejes, nombre } = await this.contextoDeGrupo(product, opciones.alGrupo);
        // Las demás variantes del grupo: una sola categoría de Ripley sirve a todas.
        const conGrupo = await this.productRepository.findOne({ where: { id: product.id }, relations: { group: true } });
        const hermanasDelGrupo: Product[] = conGrupo?.group?.id ? await this.productRepository.find({ where: { group: { id: conGrupo.group.id } } as any }) : [];
        const aiContent: any = await this.aiService.generateProductContent({
            name: nombre,
            ejes,
            description: descripcionParaLaIA(product),
            category: product.category,
            subcategory: product.subCategory,
            targetMarketplaces: ['ripley'],
            tone: 'professional',
            imageUrls: fotos,
            userId: product.owner?.id ?? userId,
            // Lo que el producto ya sabe (material, capacidad, medidas…) es el punto de partida; la IA no lo contradice.
            datosConocidos: datosConocidos((product.aiAttributes as any) ?? {}, {
                'Ancho del paquete (cm)': product.packageWidth, 'Largo del paquete (cm)': product.packageLength,
                'Alto del paquete (cm)': product.packageHeight, 'Peso del paquete (kg)': product.packageWeight,
            }),
            // La ficha HTML es información general: si ya existe, Ripley usa esa misma.
            htmlExistente: String((product.aiAttributes as any)?.descriptionHtml ?? '').trim() || null,
            // Si el producto ya tiene su categoría de Ripley no se vuelve a elegir: solo se rellenan sus atributos. Una variante sin categoría
            // usa la de su grupo (un producto con variantes tiene UNA sola categoría) y no se categoriza aparte.
            categoriasElegidas: Object.fromEntries(Object.entries({ ...categoriasDeConsenso(hermanasDelGrupo), ...categoriasElegidas(product.marketplaceIds as any) }).filter(([canal]) => canal === 'ripley')),
        });

        const ripley = aiContent?.generatedListings?.ripley ?? {};
        const completos = (obj: any): Record<string, any> =>
            Object.fromEntries(Object.entries(obj ?? {}).filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== ''));
        const chequeo = aiContent?.categoryChecks?.ripley ?? null;
        const categoriaId: string | null = aiContent?.categorizedAs?.ripley_category_id ?? null;
        const atributos = completos(ripley.attributes);
        // La descripción de Ripley es la ficha HTML general (la del producto o la recién generada); la redacción de la IA es el respaldo.
        const html: string = String(aiContent?.htmlDescription ?? '').trim();
        const contenido = completos({
            name: ripley.name, shortDescription: ripley.shortDescription, description: html || ripley.description, brand: ripley.brand,
        });
        // El título y la descripción corta son del producto en general: las opciones de las variantes (colores, tallas) no van ahí.
        if (ejes?.length) {
            const opciones = ejes.flatMap((e) => e.values ?? []);
            if (contenido.name) contenido.name = sinOpcionesDeVariantes(String(contenido.name), opciones);
            if (contenido.shortDescription) contenido.shortDescription = sinOpcionesDeVariantes(String(contenido.shortDescription), opciones);
        }
        const descripcionEsHtml = !!html;
        const faltantes: { name: string; description: string; options?: string[] }[] = [...(aiContent?.missingAttributes?.ripley ?? [])];

        // La marca solo vale si está en el catálogo aprobado de Ripley (27.116 marcas + GENÉRICO): se lleva a su escritura exacta o se avisa.
        let marca: { valor: string; valida: boolean; canonica: string | null; sugerencias: string[]; listaCargada: boolean } | null = null;
        if (this.ripleyMarcas) {
            const listaCargada = (await this.ripleyMarcas.todas()).length > 0;
            const r = await this.ripleyMarcas.revisar(String(contenido.brand ?? ''));
            marca = { ...r, listaCargada };
            if (listaCargada && r.canonica) contenido.brand = r.canonica;
            else if (listaCargada && String(contenido.brand ?? '').trim()) {
                faltantes.push({ name: 'marca', description: 'La marca no está en el catálogo aprobado de Ripley: elige una de la lista o usa GENÉRICO.', options: r.sugerencias });
            }
        }

        let guardado = false;
        if (opciones.guardar) {
            const previos: Record<string, any> = { ...((product.aiAttributes as any) || {}) };
            // Lo que el producto ya tenía de Ripley manda: la IA solo rellena lo vacío.
            product.aiAttributes = {
                ...previos,
                ripley_attributes: { ...atributos, ...completos(previos.ripley_attributes) },
                ripley: { ...contenido, ...completos(previos.ripley) },
            } as any;
            const ids: Record<string, any> = { ...((product.marketplaceIds as any) || {}) };
            if (categoriaId && !String(ids.ripley_category_id ?? '').trim()) {
                ids.ripley_category_id = categoriaId;
                if (chequeo?.ruta) ids.ripley_category_path = chequeo.ruta;
            }
            product.marketplaceIds = ids as any;
            await this.productRepository.save(product);
            // Se eligió UNA vez: las demás variantes del grupo que no tienen categoría de Ripley usan la misma.
            if (ids.ripley_category_id) {
                for (const h of hermanasDelGrupo.filter((x) => x.id !== product.id && !String((x.marketplaceIds as any)?.ripley_category_id ?? '').trim())) {
                    h.marketplaceIds = { ...((h.marketplaceIds as any) || {}), ripley_category_id: ids.ripley_category_id, ...(ids.ripley_category_path ? { ripley_category_path: ids.ripley_category_path } : {}) } as any;
                    await this.productRepository.save(h);
                }
            }
            guardado = true;
        }

        return {
            guardado,
            categoria: { id: categoriaId, ruta: chequeo?.ruta ?? ((product.marketplaceIds as any)?.ripley_category_path ?? null), confianza: chequeo?.confianza ?? 'ninguna', motivo: chequeo?.motivo ?? null },
            contenido,
            descripcionEsHtml,
            marca,
            atributos,
            faltantes,
        };
    }

    /**
     * Regenera con IA el contenido de un producto. Con `soloVacio` NO se rehace nada que ya tenga valor (título, descripción, ficha HTML,
     * lo visto en las fotos): la IA solo llena lo vacío, y el resultado trae `llenado` con lo que se llenó.
     */
    async generateAIContent(productId: string, userId: string, options?: { tone?: string; marketplaces?: string[]; soloVacio?: boolean }, storeId?: string | null) {
        const product = await this.buscarProducto(productId, userId, storeId, { owner: true });
        // Los canales con los que la IA verifica categorías y atributos son los de quien subió el producto (como siempre), no los de
        // quien pulsa el botón: un editor no tiene cuentas propias.
        const cuentaDeCanales = product.owner?.id ?? userId;
        const previos: Record<string, any> = { ...((product.aiAttributes as any) || {}) };
        const fotos = (product.images ?? []).map((i) => i.url).filter(Boolean);
        const contenidoAntes = { aiTitle: product.aiTitle, aiDescription: product.aiDescription, aiKeywords: product.aiKeywords, aiAttributes: previos };

        // La IA parte de todo lo que el producto ya tiene: nombre, texto, marca, fotos y la cuenta del dueño (para consultar a sus canales).
        const aiContent = await this.aiService.generateProductContent({
            name: product.name,
            description: descripcionParaLaIA(product),
            // Atributos, marca, peso y medidas que ya tiene (también lo importado de un canal): la IA parte de ellos y no los contradice.
            datosConocidos: datosParaRegenerar(product),
            category: product.category,
            subcategory: product.subCategory,
            targetMarketplaces: options?.marketplaces || product.targetMarketplaces || ['amazon', 'mercadolibre'],
            tone: options?.tone || 'professional',
            imageUrls: fotos,
            userId: cuentaDeCanales,
            storeId: storeId ?? undefined,
            // Regenerar no reabre la categoría de ningún canal: la que ya tiene se mantiene y solo se completan las que faltan.
            categoriasElegidas: categoriasElegidas(product.marketplaceIds as any, product.aiAttributes as any),
            // La ficha HTML es información general: se redacta aunque el producto no apunte a un canal con HTML (si no, quedaba vacía sin avisar).
            incluirHtml: true,
        });

        this.applyAiContent(product, aiContent);

        // Regenerar no borra lo que el producto ya tenía (marca, categoría elegida, atributos revisados…): la IA solo rellena lo vacío.
        // Se rehacen a propósito lo que esta acción pide: la ficha HTML y lo que se ve en las fotos.
        const marcasNuevas: string[] = Array.isArray((product.aiAttributes as any)?._ia) ? (product.aiAttributes as any)._ia : [];
        const combinados = combinarAtributos(previos, product.aiAttributes as any);
        // Quién escribió cada campo: lo que se rehízo ahora es de la IA; la marca solo si sigue siendo la que ya había o la que vieron las fotos.
        const marcasPrevias: string[] = Array.isArray(previos._ia) ? previos._ia : [];
        const rehechos = ['aiTitle', 'aiDescription', 'descriptionHtml'];
        const marcaVigente = String(previos.brand ?? '').trim() ? marcasPrevias.includes('brand') : marcasNuevas.includes('brand');
        combinados._ia = [...new Set([
            ...marcasPrevias.filter((c) => !rehechos.includes(c) && c !== 'brand'),
            ...marcasNuevas.filter((c) => rehechos.includes(c)),
            ...(marcaVigente ? ['brand'] : []),
        ])];
        if (aiContent?.htmlDescription) combinados.descriptionHtml = aiContent.htmlDescription;
        if (aiContent?.vision) {
            combinados.vision = aiContent.vision;
            combinados._visionFotos = huellaDeFotos(fotos);
        }
        product.aiAttributes = combinados as any;

        if (options?.soloVacio) {
            const r = soloLoVacio(contenidoAntes as any, { aiTitle: product.aiTitle, aiDescription: product.aiDescription, aiKeywords: product.aiKeywords, aiAttributes: combinados });
            product.aiTitle = r.final.aiTitle as any;
            product.aiDescription = r.final.aiDescription as any;
            product.aiKeywords = r.final.aiKeywords as any;
            product.aiAttributes = r.final.aiAttributes as any;
            const guardado = await this.productRepository.save(product);
            return Object.assign(guardado, { llenado: r.llenado });
        }

        return this.productRepository.save(product);
    }

    async createWithAI(dto: CreateProductWithAiDto, userId: string, storeId?: string | null) {
        // Step 1: Check for duplicate SKU within the store BEFORE calling DeepSeek
        dto.sku = (dto.sku ?? '').trim();
        // Sin SKU escrito, se genera uno con el formato de la tienda.
        if (!dto.sku) dto.sku = (await this.skuGenerator.siguientes({ userId, storeId }))[0];
        await this.assertSkuLibre(dto.sku, { userId, storeId });

        const { tone, targetMarketplaces, images = [], ...productDetails } = dto;

        // El cliente puede dar solo fotos, SKU y precio: el nombre y la descripción los completa la IA.
        const descripcionDelCliente = (dto.description ?? '').trim();
        // El formulario manda el mismo texto como nombre y como descripción: si es igual a la descripción o es demasiado
        // largo para ser un nombre, no es un nombre y lo arma la IA.
        const nombreDado = (dto.name ?? '').trim();
        const nombreDelCliente = nombreDado && nombreDado !== descripcionDelCliente && nombreDado.length <= 150 ? nombreDado : '';
        const product = this.productRepository.create({
            ...productDetails,
            name: nombreDelCliente || dto.sku,
            description: descripcionDelCliente,
            owner: { id: userId },
            ...(storeId ? { store: { id: storeId } } : {}),
            images: images.map(url => this.productRepository.manager.create(ProductImage, { url })),
            status: 'pending',
        });
        const savedProduct = await this.guardar(product, dto.sku);

        // Step 2: Call DeepSeek (Phase A + Phase B)
        const aiContent = await this.aiService.generateProductContent({
            name: nombreDelCliente,
            storeId: storeId ?? undefined,
            description: descripcionDelCliente,
            category: dto.category,
            subcategory: dto.subCategory,
            targetMarketplaces: targetMarketplaces || ['amazon', 'mercadolibre'],
            tone: tone || 'professional',
            imageUrls: images,
            userId,
        });

        // Step 3: Map AI results to product fields
        this.applyAiContent(savedProduct, aiContent);

        savedProduct.status = 'synced';
        if (!nombreDelCliente) savedProduct.name = (savedProduct.aiTitle || aiContent.vision?.suggestedName || savedProduct.name || dto.sku).slice(0, 255);
        if (!descripcionDelCliente) savedProduct.description = savedProduct.aiDescription || aiContent.vision?.description || '';

        // Step 4: Return the fully enriched product, con lo que la IA vio y lo que aún falta
        const guardado = await this.productRepository.save(savedProduct);
        return Object.assign(guardado, {
            aiReport: {
                vision: aiContent.vision ?? null,
                missingAttributes: aiContent.missingAttributes ?? {},
                estimated: (guardado.aiAttributes as any)?.estimated ?? null,
            },
        });
    }

    async findAllForExport(scope: SkuScope, filters?: ExportQueryDto): Promise<Product[]> {
        const qb = this.enLaTienda(this.productRepository.createQueryBuilder('product').leftJoinAndSelect('product.images', 'image').leftJoinAndSelect('product.group', 'grp'), scope)
            .orderBy('product.createdAt', 'DESC');

        const condicionDeEstado = this.filtroDeEstado(filters?.estado);
        if (condicionDeEstado) qb.andWhere(condicionDeEstado);

        if (filters?.search) {
            qb.andWhere(
                '(product.name ILIKE :q OR product.sku ILIKE :q OR product.description ILIKE :q)',
                { q: `%${filters.search}%` },
            );
        }

        if (filters?.marketplace) qb.andWhere(this.conVariantes(ProductsService.EN_CANAL), { mp: filters.marketplace.toLowerCase() });

        if (filters?.category) {
            qb.andWhere('product.category ILIKE :category', { category: `%${filters.category}%` });
        }

        if (filters?.subCategory) {
            qb.andWhere('product.subCategory ILIKE :subCategory', { subCategory: `%${filters.subCategory}%` });
        }

        if (filters?.minPrice !== undefined) {
            qb.andWhere('product.price >= :minPrice', { minPrice: filters.minPrice });
        }

        if (filters?.maxPrice !== undefined) {
            qb.andWhere('product.price <= :maxPrice', { maxPrice: filters.maxPrice });
        }

        if (filters?.inStock) {
            qb.andWhere('product.stock > 0');
        }

        return qb.getMany();
    }

    async update(id: string, updateDto: Partial<CreateProductDto>, userId: string, storeId?: string | null) {
        const product = await this.buscarProducto(id, userId, storeId, { store: true });

        const { images, ...productDetails } = updateDto;
        // El SKU se puede corregir mientras el producto no se haya publicado en ningún canal; después identifica la ficha
        // en cada canal y ya no se cambia.
        if (productDetails.sku !== undefined) {
            const nuevo = productDetails.sku.trim();
            if (nuevo && nuevo.toLowerCase() !== product.sku.trim().toLowerCase()) {
                if (await this.tienePublicaciones(product.id)) {
                    throw new BadRequestException('El SKU no se puede cambiar una vez publicado. Si te equivocaste, elimina el producto y créalo de nuevo.');
                }
                await this.assertSkuLibre(nuevo, { userId, storeId: product.store?.id ?? null }, product.id);
                productDetails.sku = nuevo;
            } else {
                delete (productDetails as any).sku;
            }
        }
        Object.assign(product, productDetails);

        if (images && images.length > 0) {
            product.images = images.map(url => this.productRepository.manager.create(ProductImage, { url }));
        }

        return this.productRepository.save(product);
    }

    /**
     * Para quien solo puede tocar lo que no está en ningún canal (el MCP): si el producto, o cualquier variante de su grupo,
     * tiene un vínculo con un canal.
     */
    async estadoParaEditarSinPublicar(id: string, userId: string, storeId: string): Promise<{ name: string; groupId: string | null; vinculado: boolean }> {
        const propio = await this.buscarProducto(id, userId, storeId);
        const conGrupo = await this.productRepository.findOne({ where: { id: propio.id }, relations: { group: true } });
        const groupId = conGrupo?.group?.id ?? null;
        const ids = groupId
            ? (await this.productRepository.find({ where: { group: { id: groupId } }, select: { id: true } })).map((p) => p.id)
            : [propio.id];
        const vinculos = await this.productRepository.manager.count(ListingLink, { where: ids.map((x) => ({ product: { id: x } })) });
        return { name: propio.name, groupId, vinculado: vinculos > 0 };
    }

    /** El precio, el stock y los vínculos con canales de un producto, para decidir cómo cambiar su inventario desde el MCP. */
    async estadoParaCambiarInventario(id: string, userId: string, storeId: string) {
        const product = await this.buscarProducto(id, userId, storeId);
        const links = await this.productRepository.manager.find(ListingLink, { where: { product: { id: product.id } }, relations: { connection: { store: true } } });
        return {
            name: product.name,
            sku: product.sku,
            price: product.price != null ? Number(product.price) : null,
            salePrice: product.salePrice != null ? Number(product.salePrice) : null,
            stock: product.stock,
            vinculos: links.map((l) => ({
                marketplace: l.marketplace,
                estado: l.syncStatus as string,
                deLaTienda: l.connection?.store?.id === storeId,
                precioPropio: l.priceOverride != null && Number(l.priceOverride) > 0 ? Number(l.priceOverride) : null,
            })),
        };
    }

    /** ¿Ya se intentó publicar este producto en algún canal? Desde ahí su SKU no se cambia. */
    private async tienePublicaciones(productId: string): Promise<boolean> {
        return (await this.productRepository.manager.count(ListingLink, { where: { product: { id: productId } } })) > 0;
    }

    async save(product: Product) {
        return this.productRepository.save(product);
    }

    /**
     * Borra un producto de la tienda activa: cualquiera con permiso de editor en ella puede, sea quien sea el que lo creó.
     * (Los productos anteriores a las tiendas, sin tienda, solo los borra su dueño.)
     */
    async remove(id: string, userId: string, storeId?: string) {
        const product = storeId
            ? await this.productRepository.findOne({
                where: [{ id, store: { id: storeId } }, { id, store: IsNull(), owner: { id: userId } }],
            })
            : await this.productRepository.findOne({ where: { id, owner: { id: userId } } });
        if (!product) throw new NotFoundException('Producto no encontrado');
        // Las fotos que quedan sin dueño se borran de Cloudinary, salvo las de un producto que sigue en algún canal o que otro usa.
        const fotos = this.limpiezaDeFotos ? await fotosBorrables(this.productRepository.manager, [{ columna: 'id', valor: product.id }]).catch(() => [] as string[]) : [];
        const eliminado = await this.productRepository.remove(product);
        if (fotos.length) void this.limpiezaDeFotos!.borrar(fotos).catch(() => undefined);
        return eliminado;
    }

    /**
     * Elimina varios productos de la tienda activa. Cada uno sigue las reglas de siempre (permiso, tienda, limpieza de fotos);
     * uno que no se pueda eliminar no frena a los demás y se devuelve con su motivo.
     */
    async removeMany(ids: string[], userId: string, storeId?: string) {
        const unicos = [...new Set((ids ?? []).filter(Boolean))];
        const resultado = { eliminados: 0, omitidos: [] as { id: string; motivo: string }[] };
        for (const id of unicos) {
            try {
                await this.remove(id, userId, storeId);
                resultado.eliminados++;
            } catch (error: any) {
                resultado.omitidos.push({ id, motivo: String(error?.response?.message ?? error?.message ?? 'No se pudo eliminar.').slice(0, 200) });
            }
        }
        return resultado;
    }

    /**
     * Vuelca lo que generó la IA sobre el producto.
     *
     * Cada canal responde con una forma distinta: Mercado Libre y Amazon
     * traen `title` y sus atributos agrupados, mientras que Falabella usa
     * `name` y deja marca, modelo y condición sueltos en la raíz. Antes solo
     * se leía el primer canal buscando `title` y `attributes`, así que todo
     * lo de Falabella se perdía en silencio y luego la publicación fallaba
     * pidiendo datos que la IA sí había generado.
     */
    applyAiContent(product: Product, aiContent: any): void {
        const listings = aiContent?.generatedListings ?? aiContent ?? {};
        // El título de Ripley va en mayúsculas y con sus propias reglas: no debe ser el título general del producto.
        // Intercorp tampoco: sus atributos son los de su categoría y no deben pasar a ser los generales del producto.
        const primero = Object.entries(listings).find(([canal]) => canal !== 'ripley' && canal !== 'intercorp')?.[1] as any;

        if (primero) {
            // Falabella nombra el título como `name`.
            product.aiTitle = primero.title || primero.name || product.aiTitle;
            product.aiDescription = primero.description || product.aiDescription;

            const bulletPoints = typeof primero.bullet_points === 'string'
                ? [primero.bullet_points]
                : primero.bullet_points;
            product.aiKeywords = bulletPoints || product.aiKeywords;

            if (typeof primero.attributes === 'object' && primero.attributes) {
                product.aiAttributes = primero.attributes;
            }
        }

        // Los campos propios de Falabella se suman a los atributos, que es
        // donde los busca la publicación. No pisan lo que ya hubiera.
        const falabella = (listings as any).falabella;
        if (falabella) {
            const propios: Record<string, any> = {
                brand: falabella.brand,
                model: falabella.model,
                productionCountry: falabella.productionCountry,
                conditionType: falabella.conditionType,
            };
            for (const clave of Object.keys(propios)) {
                if (!propios[clave]) delete propios[clave];
            }
            product.aiAttributes = { ...((product.aiAttributes as any) || {}), ...propios };

            // Si Falabella fue el único canal pedido, su descripción es la buena.
            if (!product.aiDescription && falabella.description) {
                product.aiDescription = falabella.description;
            }
        }

        // Los atributos de cada canal se guardan aparte: el primero ya no tapa a los demás.
        // Mercado Libre los manda con su id; los de Falabella se leen por nombre, desde la raíz.
        const completos = (obj: any): Record<string, any> =>
            Object.fromEntries(Object.entries(obj ?? {}).filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== ''));
        const meli = completos((listings as any).mercadolibre?.attributes);
        if (Object.keys(meli).length) {
            product.aiAttributes = { ...((product.aiAttributes as any) || {}), mercadolibre_attributes: meli };
        }
        // Ripley: sus atributos (ya llevados a sus listas cerradas) y su propio contenido se guardan aparte.
        const ripley = (listings as any).ripley;
        if (ripley) {
            const delRipley = completos(ripley.attributes);
            const propios = completos({ name: ripley.name, shortDescription: ripley.shortDescription, description: ripley.description, brand: ripley.brand });
            product.aiAttributes = {
                ...((product.aiAttributes as any) || {}),
                ...(Object.keys(delRipley).length ? { ripley_attributes: delRipley } : {}),
                ...(Object.keys(propios).length ? { ripley: propios } : {}),
            };
        }
        // Intercorp: su título, su marca y los atributos de su categoría se guardan aparte (la descripción es la ficha HTML general).
        const intercorp = (listings as any).intercorp;
        if (intercorp) {
            const delIntercorp = completos(intercorp.attributes);
            const propios = completos({ name: intercorp.name, brand: intercorp.brand });
            product.aiAttributes = {
                ...((product.aiAttributes as any) || {}),
                ...(Object.keys(delIntercorp).length ? { intercorp_attributes: delIntercorp } : {}),
                ...(Object.keys(propios).length ? { intercorp: propios } : {}),
            };
            if (!primero && !product.aiTitle && intercorp.name) product.aiTitle = intercorp.name;
        }
        const delFalabella = completos((listings as any).falabella?.attributes);
        if (Object.keys(delFalabella).length) {
            product.aiAttributes = { ...delFalabella, ...((product.aiAttributes as any) || {}) };
        }

        // Medidas del paquete: las que dio el cliente mandan; si no, las estimadas quedan marcadas para revisión.
        const paquete = aiContent?.packageEstimate;
        if (paquete) {
            if (product.packageWidth == null) product.packageWidth = paquete.width;
            if (product.packageLength == null) product.packageLength = paquete.length;
            if (product.packageHeight == null) product.packageHeight = paquete.height;
            if (product.packageWeight == null) product.packageWeight = paquete.weight;
        }
        if (paquete || Object.keys(aiContent?.estimatedAttributes ?? {}).length) {
            product.aiAttributes = {
                ...((product.aiAttributes as any) || {}),
                estimated: { measures: !!paquete && !paquete.fromClient, attributes: aiContent?.estimatedAttributes ?? {} },
            };
        }

        // Ficha HTML estándar de la agencia (Falabella, Shopify, WooCommerce).
        if (aiContent?.htmlDescription) {
            product.aiAttributes = { ...((product.aiAttributes as any) || {}), descriptionHtml: aiContent.htmlDescription };
        }

        // Lo que se vio en las fotos: la marca y el color quedan listos para publicar.
        const vision = aiContent?.vision;
        let marcaDeLasFotos = false;
        if (vision) {
            const actuales = (product.aiAttributes as any) || {};
            marcaDeLasFotos = !String(actuales.brand ?? '').trim() && !!vision.brand;
            product.aiAttributes = {
                ...actuales,
                brand: actuales.brand || vision.brand || undefined,
                color: actuales.color || vision.color || undefined,
                vision,
            };
        }

        // Código de barras (UPC/EAN), como el SKU: se busca para todos los productos (solo se muestra al ir a Intercorp, que lo exige).
        // Si no tiene uno, el leído en las fotos o el escrito en sus textos, siempre con dígito de control válido.
        {
            const actuales = (product.aiAttributes as any) || {};
            if (!String(actuales.ean ?? '').trim() && !String(actuales.gtin ?? '').trim()) {
                const hallado = upcDelProducto(actuales, [product.name, product.description, product.aiTitle, product.aiDescription]);
                if (hallado) product.aiAttributes = { ...actuales, ean: hallado.codigo, ean_origen: hallado.origen } as any;
            }
        }

        if (aiContent?.categorizedAs) {
            // Una categoría que el producto ya tenía no se cambia al regenerar: la IA solo completa las que faltaban.
            product.marketplaceIds = fusionarCategorias((product.marketplaceIds as any) || {}, aiContent.categorizedAs) as any;
        }

        // Resultado de verificar la categoría de Falabella: queda anotado para que la Ficha avise si hay que revisarla.
        const chequeo = aiContent?.categoryChecks?.falabella;
        // Una categoría que el producto ya tenía no se verifica de nuevo ni se marca como dudosa: no se reabrió.
        if (chequeo && chequeo.confianza !== 'elegida') {
            const atributos: Record<string, any> = { ...((product.aiAttributes as any) || {}) };
            if (chequeo.id) atributos._categoriaVerificada = chequeo.id;
            if (chequeo.id && chequeo.confianza === 'alta') delete atributos._categoriaDudosa;
            else atributos._categoriaDudosa = { id: chequeo.id ?? null, motivo: chequeo.motivo ?? 'revisa que la categoría sea la correcta' };
            product.aiAttributes = atributos as any;
        }

        // Lo que la IA acaba de escribir queda anotado: la Ficha lo muestra con su etiqueta hasta que una persona lo edite.
        const escritoPorIA: CampoGeneral[] = [];
        if (primero?.title || primero?.name) escritoPorIA.push('aiTitle');
        if (primero?.description || (listings as any).falabella?.description) escritoPorIA.push('aiDescription');
        if (aiContent?.htmlDescription) escritoPorIA.push('descriptionHtml');
        if (marcaDeLasFotos) escritoPorIA.push('brand');
        if (escritoPorIA.length) product.aiAttributes = marcarComoIA(product.aiAttributes as any, escritoPorIA) as any;
    }

}