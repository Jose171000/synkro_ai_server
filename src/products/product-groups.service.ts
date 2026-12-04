import { datosParaRegenerar, descripcionParaLaIA } from '../ai/entrada-para-regenerar';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { soloLoVacio } from './solo-vacio';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { Product } from './entities/product.entity';
import { ProductImage } from './entities/product-image.entity';
import { EjeDeVariacion, ProductGroup } from './entities/product-group.entity';
import { ProductsService } from './products.service';
import { AiService } from '../ai/ai.service';
import { SkuGeneratorService } from './sku-generator.service';
import { atributosConVariante, atributosConVarianteEnCanales, tituloDeVariante } from './titulos-de-variante';
import { DeteccionDeVariantes, MAX_IMAGES, ProductVisionService } from '../ai/product-vision.service';
import { fotosParaIA } from './fotos-para-ia';
import { atributosTrasRegenerar, sinAtributosDeEje } from './regenerar-grupo';
import { categoriasDeConsenso, categoriasElegidas, fusionarCategorias } from '../ai/categorias-elegidas';
import { renombrarClaveDeValores, renombrarEje } from './renombrar-eje';
import {
    asignarSkus, claveDeCombinacion, etiquetaDe, MAX_VARIANTES, normalizar, normalizarEjes, valoresDeVariante, ValoresDeVariante,
} from './variantes';

/** Quién actúa y en qué tienda. */
export interface AmbitoDeGrupo {
    userId: string;
    storeId: string;
}

export interface VarianteEntrada {
    values: Record<string, string>;
    sku?: string | null;
    price?: number | null;
    stock?: number | null;
    images?: string[];
    /** Precio con descuento y su vigencia (AAAA-MM-DD). Opcionales: los usa la carga masiva. */
    salePrice?: number | null;
    saleStartDate?: string | null;
    saleEndDate?: string | null;
}

export interface CrearGrupoEntrada {
    /** Código del grupo (en Falabella es el ParentSku). Sin él, se genera con el formato de la tienda. */
    parentSku?: string;
    /** Sin nombre, se usa el código mientras tanto y la IA lo reemplaza desde las fotos. */
    name?: string;
    description?: string;
    category?: string;
    subCategory?: string;
    targetMarketplaces?: string[];
    /** Genera con IA, una sola vez para todo el grupo, los datos que el cliente no escribió. */
    generateWithAi?: boolean;
    /** Como en la carga masiva: la IA estima todo lo que falte (datos obligatorios, medidas del paquete) para publicar sin revisión. */
    estimar?: boolean;
    axes: { name: string; values: string[] }[];
    variants: VarianteEntrada[];
}

export interface AgregarVariantesEntrada {
    /** Solo al convertir un producto simple en grupo: los ejes completos (con el valor del producto actual incluido). */
    axes?: { name: string; values: string[] }[];
    /** Solo al convertir: qué variante es el producto que ya existe (ej. {Color:'Rojo', Talla:'M'}). */
    thisVariant?: Record<string, string>;
    variants: VarianteEntrada[];
}

export interface VistaDeGrupo {
    /** Resultado de la generación con IA, si se pidió. Un fallo no impide que el grupo quede creado. */
    ia?: { ok: boolean; motivo?: string };
    id: string;
    name: string;
    parentSku: string;
    axes: EjeDeVariacion[];
    variants: {
        id: string;
        sku: string;
        name: string;
        price: number | null;
        stock: number;
        variantValues: ValoresDeVariante | null;
        images: string[];
    }[];
}

/**
 * Crea y amplía productos con variantes. Cada variante es un producto (con su SKU único en la tienda, precio, stock y
 * fotos) enlazado a un grupo; todo se guarda en una transacción, así un fallo a medias no deja variantes sueltas.
 */
@Injectable()
export class ProductGroupsService {
    constructor(
        @InjectRepository(Product) private readonly productRepository: Repository<Product>,
        @InjectRepository(ProductGroup) private readonly groupRepository: Repository<ProductGroup>,
        private readonly dataSource: DataSource,
        private readonly products: ProductsService,
        private readonly ai: AiService,
        private readonly vision: ProductVisionService,
        private readonly skuGenerator: SkuGeneratorService,
    ) { }

    // ─────────────────────────────────────────────────────────────
    // Crear un grupo con sus variantes
    // ─────────────────────────────────────────────────────────────

    async crear(entrada: CrearGrupoEntrada, ambito: AmbitoDeGrupo): Promise<VistaDeGrupo> {
        const parentSku = String(entrada?.parentSku ?? '').trim() || (await this.skuGenerator.siguientes({ userId: ambito.userId, storeId: ambito.storeId }))[0];
        const name = String(entrada?.name ?? '').trim() || parentSku;

        const ejes = normalizarEjes(entrada.axes);
        const variantes = this.variantesValidas(entrada.variants, ejes);
        await this.codigoDeGrupoLibre(parentSku, ambito);
        const skus = await this.resolverSkus(parentSku, variantes, ejes, ambito);

        const grupoId = await this.dataSource.transaction(async (manager) => {
            const grupo = await this.guardar(manager, manager.create(ProductGroup, {
                name, parentSku, axes: ejes, owner: { id: ambito.userId } as any, store: { id: ambito.storeId } as any,
            }), parentSku);
            for (let i = 0; i < variantes.length; i++) {
                await this.guardarVariante(manager, grupo, variantes[i], skus[i], ejes, {
                    name, description: entrada.description, category: entrada.category,
                    subCategory: entrada.subCategory, targetMarketplaces: entrada.targetMarketplaces,
                }, ambito);
            }
            return grupo.id;
        });
        const vista = await this.obtener(grupoId, ambito);
        if (entrada.generateWithAi) vista.ia = await this.generarContenido(grupoId, { ...entrada, name }, ambito, vista, { sinNombre: !String(entrada?.name ?? '').trim(), sinDescripcion: !String(entrada?.description ?? '').trim() });
        return vista.ia ? { ...(await this.obtener(grupoId, ambito)), ia: vista.ia } : vista;
    }

    /** Id del grupo de la tienda con ese código (sin importar mayúsculas ni espacios); null si no existe. */
    async idPorCodigo(parentSku: string, ambito: AmbitoDeGrupo): Promise<string | null> {
        const grupo = await this.groupRepository.createQueryBuilder('g')
            .select('g.id', 'id')
            .where('g."storeId" = :storeId', { storeId: ambito.storeId })
            .andWhere('LOWER(TRIM(g."parentSku")) = LOWER(TRIM(:codigo))', { codigo: parentSku })
            .getRawOne<{ id: string }>();
        return grupo?.id ?? null;
    }

    /**
     * Genera con IA, una sola vez, el contenido de un grupo ya creado y lo reparte entre sus variantes (lo usa la carga masiva,
     * que crea el grupo y después lo completa; si la IA falla, el trabajo se reintenta sin volver a crear el grupo).
     */
    async completarConIA(grupoId: string, entrada: Omit<CrearGrupoEntrada, 'axes' | 'variants'>, ambito: AmbitoDeGrupo): Promise<{ ok: boolean; motivo?: string }> {
        const vista = await this.obtener(grupoId, ambito);
        const name = String(entrada?.name ?? '').trim();
        return this.generarContenido(grupoId, { ...entrada, name: name || vista.name, axes: [], variants: [] }, ambito, vista, {
            sinNombre: !name,
            sinDescripcion: !String(entrada?.description ?? '').trim(),
        });
    }

    /** Filtro previo: ¿las fotos y el texto indican que el producto tiene variantes? Devuelve null si no se pudo comprobar. */
    async detectar(imageUrls: string[], texto?: string, userId?: string): Promise<DeteccionDeVariantes | null> {
        return this.vision.detectarVariantes(imageUrls ?? [], texto, userId);
    }

    /**
     * Genera una sola vez, con IA, el contenido del grupo (categoría, descripción, atributos, medidas) y lo reparte entre
     * todas las variantes: cada una conserva su título con su combinación y recibe sus valores como atributos (Color, Talla…).
     * Si la IA falla, las variantes quedan creadas igual y se avisa.
     */
    private async generarContenido(
        grupoId: string,
        entrada: CrearGrupoEntrada,
        ambito: AmbitoDeGrupo,
        vista: VistaDeGrupo,
        faltaba: { sinNombre: boolean; sinDescripcion: boolean },
    ): Promise<{ ok: boolean; motivo?: string }> {
        try {
            const variantes = await this.productRepository.find({ where: { group: { id: grupoId } }, order: { createdAt: 'ASC' } });
            // Una foto de cada variante primero (así la IA ve todos los colores), y luego las demás.
            const urls = fotosParaIA(variantes, MAX_IMAGES);

            const contenido = await this.ai.generateProductContent({
                storeId: ambito.storeId,
                // Sin nombre escrito la IA parte de las fotos, no del código usado mientras tanto.
                name: faltaba.sinNombre ? '' : String(entrada.name ?? ''),
                description: entrada.description ?? '',
                category: entrada.category,
                subcategory: entrada.subCategory,
                targetMarketplaces: entrada.targetMarketplaces?.length ? entrada.targetMarketplaces : ['mercadolibre', 'falabella'],
                imageUrls: urls,
                userId: ambito.userId,
                ejes: vista.axes,
                ...(entrada.estimar ? { estimar: true } : {}),
            });

            const molde: any = { aiAttributes: {}, marketplaceIds: {}, aiTitle: undefined, aiDescription: undefined, aiKeywords: undefined };
            this.products.applyAiContent(molde, contenido);

            // Sin nombre escrito, el del grupo y el de cada variante pasan a ser el que armó la IA.
            const nombreDeLaIa = faltaba.sinNombre ? String(molde.aiTitle || (contenido as any)?.vision?.suggestedName || '').trim().slice(0, 150) : '';
            if (nombreDeLaIa) await this.groupRepository.update(grupoId, { name: nombreDeLaIa } as any);

            for (const variante of variantes) {
                const etiqueta = etiquetaDe(variante.variantValues ?? {}, vista.axes);
                if (nombreDeLaIa) variante.name = `${nombreDeLaIa} - ${etiqueta}`.slice(0, 250);
                if (faltaba.sinDescripcion && molde.aiDescription) variante.description = molde.aiDescription;
                variante.aiTitle = tituloDeVariante(molde.aiTitle, etiqueta, vista.axes.flatMap((e) => e.values)) as any;
                variante.aiDescription = molde.aiDescription;
                variante.aiKeywords = molde.aiKeywords;
                variante.marketplaceIds = { ...(molde.marketplaceIds ?? {}) };
                // Cada variante lleva sus propios valores como atributos (Color: Rojo, Talla: M) y lo común del grupo.
                // Los atributos de color y talla que la IA dedujo para el grupo (p. ej. «Multicolor», «38») no valen para una variante: mandan los suyos.
                variante.aiAttributes = atributosConVarianteEnCanales({ ...(molde.aiAttributes ?? {}), ...(variante.variantValues ?? {}) }, variante.variantValues);
                if (molde.packageWidth != null) {
                    variante.packageWidth = molde.packageWidth; variante.packageLength = molde.packageLength;
                    variante.packageHeight = molde.packageHeight; variante.packageWeight = molde.packageWeight;
                }
                variante.status = 'synced';
                await this.productRepository.save(variante);
            }
            return { ok: true };
        } catch (error: any) {
            return { ok: false, motivo: String(error?.response?.message ?? error?.message ?? 'La IA no pudo generar el contenido') };
        }
    }

    /**
     * Regenera con IA el contenido de un grupo UNA sola vez y lo reparte entre todas sus variantes. La IA recibe la información
     * general del grupo (nombre, descripción, categoría), los ejes con todos sus valores y una foto de cada variante (hasta el
     * límite de fotos del análisis). Se rehacen el título, la descripción, la ficha HTML y lo que se ve en las fotos; el resto
     * de lo que cada variante ya tenía se conserva, y su color, talla, nombre, precio y stock no se tocan.
     */
    async regenerarContenido(grupoId: string, opciones: { tone?: string; marketplaces?: string[]; soloVacio?: boolean }, ambito: AmbitoDeGrupo): Promise<{ variantes: number; titulo: string | null; llenado?: string[] }> {
        const vista = await this.obtener(grupoId, ambito);
        const grupo = await this.groupRepository.findOne({ where: { id: grupoId }, relations: { owner: true } });
        const variantes = await this.productRepository.find({ where: { group: { id: grupoId } }, order: { createdAt: 'ASC' } });
        if (!grupo || !variantes.length) throw new NotFoundException('Grupo no encontrado');
        const base = variantes[0];
        const fotos = fotosParaIA(variantes, MAX_IMAGES);

        const contenido = await this.ai.generateProductContent({
            storeId: ambito.storeId,
            name: grupo.name,
            description: descripcionParaLaIA(base),
            datosConocidos: datosParaRegenerar(base, (vista.axes ?? []).map((e: { name: string }) => e.name)),
            category: variantes.map((v) => v.category).find(Boolean),
            subcategory: variantes.map((v) => v.subCategory).find(Boolean),
            targetMarketplaces: opciones.marketplaces?.length ? opciones.marketplaces : (base.targetMarketplaces?.length ? base.targetMarketplaces : ['amazon', 'mercadolibre']),
            // La ficha HTML es información general: se redacta aunque el grupo no apunte a un canal con HTML.
            incluirHtml: true,
            tone: opciones.tone || 'professional',
            imageUrls: fotos,
            // Las cuentas de canales con las que la IA verifica categorías y atributos son las de quien subió el producto.
            userId: grupo.owner?.id ?? ambito.userId,
            ejes: vista.axes,
            // Regenerar no reabre la categoría de ningún canal: la que ya tiene el grupo (en cualquiera de sus variantes) se mantiene.
            categoriasElegidas: variantes.reduce((acc, v) => ({ ...categoriasElegidas(v.marketplaceIds as any, v.aiAttributes as any), ...acc }), {} as Record<string, string>),
        });

        const molde: any = { aiAttributes: {}, marketplaceIds: {}, aiTitle: undefined, aiDescription: undefined, aiKeywords: undefined };
        this.products.applyAiContent(molde, contenido);
        const delGrupo = sinAtributosDeEje(molde.aiAttributes, vista.axes);
        const titulo = String(molde.aiTitle ?? '').trim();

        // Ninguna variante tenía título de IA: el nombre del grupo es el que escribió la persona o el de la carga, y los canales usan el del grupo
        // antes que el título de IA. Sin título previo, el de IA pasa a ser el nombre del grupo (el nombre original se conserva en cada variante).
        const teniaTituloIA = variantes.some((v) => String(v.aiTitle ?? '').trim() !== '');
        let llenado: string[] | undefined;
        for (const v of variantes) {
            const antesDeLaVariante = { aiTitle: v.aiTitle, aiDescription: v.aiDescription, aiKeywords: v.aiKeywords, aiAttributes: v.aiAttributes as any };
            if (titulo) v.aiTitle = titulo as any;
            if (molde.aiDescription) v.aiDescription = molde.aiDescription;
            if (molde.aiKeywords) v.aiKeywords = molde.aiKeywords;
            // Una categoría que la variante ya tenía no se cambia; si otra variante del grupo ya la tenía, se completa en las que no.
            v.marketplaceIds = fusionarCategorias((v.marketplaceIds as any) || {}, molde.marketplaceIds ?? {}) as any;
            v.aiAttributes = atributosConVarianteEnCanales(
                atributosTrasRegenerar(v.aiAttributes as any, delGrupo, { htmlDescription: (contenido as any)?.htmlDescription, vision: (contenido as any)?.vision }, fotos) as any,
                v.variantValues,
            ) as any;
            // «Solo lo vacío»: lo que la variante ya tenía lleno se queda como estaba.
            if (opciones.soloVacio) {
                const r = soloLoVacio(antesDeLaVariante, { aiTitle: v.aiTitle, aiDescription: v.aiDescription, aiKeywords: v.aiKeywords, aiAttributes: v.aiAttributes as any });
                v.aiTitle = r.final.aiTitle as any;
                v.aiDescription = r.final.aiDescription as any;
                v.aiKeywords = r.final.aiKeywords as any;
                v.aiAttributes = r.final.aiAttributes as any;
                // El contenido compartido es el mismo en todas; de los atributos se informa los de la primera variante.
                llenado = llenado ? [...new Set([...llenado, ...r.llenado.filter((x) => !/atributo/.test(x))])] : r.llenado;
            }
            // Las medidas del paquete que el cliente no dio se completan con las estimadas.
            if (v.packageWidth == null && molde.packageWidth != null) v.packageWidth = molde.packageWidth;
            if (v.packageLength == null && molde.packageLength != null) v.packageLength = molde.packageLength;
            if (v.packageHeight == null && molde.packageHeight != null) v.packageHeight = molde.packageHeight;
            if (v.packageWeight == null && molde.packageWeight != null) v.packageWeight = molde.packageWeight;
            await this.productRepository.save(v);
        }
        // El título común es también el nombre del grupo: de ahí sale el nombre compartido de las variantes agrupadas.
        // «Solo lo vacío» no rebautiza un grupo con nombre cuando ya había un título de IA (que la persona pudo haber revisado).
        if (titulo && (!opciones.soloVacio || !String(grupo.name ?? '').trim() || !teniaTituloIA)) await this.groupRepository.update(grupoId, { name: titulo.slice(0, 250) } as any);
        return { variantes: variantes.length, titulo: titulo || null, ...(llenado ? { llenado } : {}) };
    }

    /**
     * Cambia el NOMBRE de un eje de variación («Talla» → «Tamaño cama») en el grupo y en cada una de sus variantes, para que coincida con lo
     * que pide un canal. Los valores, el orden y todo lo demás quedan igual. No toca ningún canal.
     */
    async renombrarEje(grupoId: string, desde: string, hasta: string, ambito: AmbitoDeGrupo): Promise<{ eje: string; variantes: number }> {
        const vista = await this.obtener(grupoId, ambito);
        const ejes = renombrarEje(vista.axes, desde, hasta);
        const nuevo = ejes.find((e) => !vista.axes.includes(e))?.name ?? hasta;
        const variantes = await this.productRepository.find({ where: { group: { id: grupoId } } });
        await this.dataSource.transaction(async (manager) => {
            await manager.update(ProductGroup, grupoId, { axes: ejes } as any);
            for (const v of variantes) {
                await manager.update(Product, v.id, { variantValues: renombrarClaveDeValores(v.variantValues as any, desde, nuevo) } as any);
            }
        });
        return { eje: nuevo, variantes: variantes.length };
    }

    /**
     * Cambia el CÓDIGO del grupo (el que los canales reciben como identificador de la familia: ParentSku, variant_id…). Sirve para reparar un
     * grupo cuyo código chocó con el SKU de otro producto. El código nuevo debe estar libre en la tienda (ni SKU de producto ni código de otro
     * grupo); sin indicarlo se usa el siguiente libre. Los SKU de las variantes no cambian. Si alguna variante ya está en Falabella no se hace:
     * allí el ParentSku queda fijo y cambiarlo solo aquí los desincronizaría. No envía nada a ningún canal.
     */
    async cambiarCodigo(grupoId: string, codigoNuevo: string | undefined, ambito: AmbitoDeGrupo): Promise<{ anterior: string; nuevo: string; variantes: number; canales: string[] }> {
        const vista = await this.obtener(grupoId, ambito);
        const anterior = vista.parentSku;
        const nuevo = String(codigoNuevo ?? '').trim() || (await this.skuGenerator.siguientes({ userId: ambito.userId, storeId: ambito.storeId }))[0];
        if (nuevo.toLowerCase() === anterior.trim().toLowerCase()) throw new BadRequestException('Ese ya es el código del grupo.');
        await this.codigoDeGrupoLibre(nuevo, ambito);

        const enlaces: { marketplace: string }[] = await this.dataSource.query(
            `SELECT DISTINCT l.marketplace FROM listing_links l JOIN products p ON p.id = l."productId" WHERE p."groupId" = $1 AND l."syncStatus" <> 'removed'`,
            [grupoId],
        );
        const canales = enlaces.map((e) => e.marketplace);
        if (canales.includes('falabella')) {
            throw new ConflictException('Este grupo ya está en Falabella con su código actual y allí no se puede cambiar; cambiarlo solo en Synkro los desincronizaría. Se resuelve desde Falabella.');
        }
        await this.dataSource.transaction(async (manager) => {
            await manager.update(ProductGroup, grupoId, { parentSku: nuevo } as any);
            await manager.query(
                `UPDATE listing_links SET "parentSku" = $2 WHERE "parentSku" = $3 AND "productId" IN (SELECT id FROM products WHERE "groupId" = $1)`,
                [grupoId, nuevo, anterior],
            );
        });
        return { anterior, nuevo, variantes: vista.variants?.length ?? 0, canales };
    }

    /**
     * Corrige los atributos de color y talla guardados en cada variante para que digan los de ESA variante (no el «Multicolor» o la
     * talla que la IA dedujo para todo el grupo). No usa la IA ni toca nada más; devuelve cuántas variantes cambió.
     */
    async alinearEjes(grupoId: string, ambito: AmbitoDeGrupo): Promise<{ variantes: number; corregidas: number }> {
        await this.obtener(grupoId, ambito);
        const variantes = await this.productRepository.find({ where: { group: { id: grupoId } } });
        let corregidas = 0;
        for (const v of variantes) {
            const antes = (v.aiAttributes ?? {}) as Record<string, any>;
            const despues = atributosConVarianteEnCanales(antes, v.variantValues);
            if (JSON.stringify(antes) === JSON.stringify(despues)) continue;
            v.aiAttributes = despues as any;
            await this.productRepository.save(v);
            corregidas++;
        }
        return { variantes: variantes.length, corregidas };
    }

    // ─────────────────────────────────────────────────────────────
    // Agregar variantes a un producto que ya existe
    // ─────────────────────────────────────────────────────────────

    /**
     * Agrega variantes a un producto ya creado. Si el producto es simple, se convierte en grupo: conserva su SKU, su
     * stock, sus fotos y sus enlaces a los canales, y pasa a ser la primera variante (su SKU es el código del grupo).
     * Si ya pertenece a un grupo, las variantes se suman a ese grupo; los valores nuevos de un eje se añaden solos, pero
     * no se pueden añadir ejes nuevos.
     */
    async agregarVariantes(productoId: string, entrada: AgregarVariantesEntrada, ambito: AmbitoDeGrupo): Promise<VistaDeGrupo> {
        const producto = await this.productoDelAmbito(productoId, ambito);
        if (!Array.isArray(entrada?.variants) || !entrada.variants.length) throw new BadRequestException('Indica al menos una variante nueva.');

        let grupo: ProductGroup | null = null;
        let ejes: EjeDeVariacion[];
        let existentes: Product[] = [];
        let valoresDelActual: ValoresDeVariante | null = null;

        if (producto.group) {
            grupo = await this.groupRepository.findOne({ where: { id: producto.group.id }, relations: { store: true, owner: true } });
            if (!grupo) throw new NotFoundException('Grupo no encontrado');
            existentes = await this.productRepository.find({ where: { group: { id: grupo.id } } });
            ejes = this.ampliarEjes(grupo.axes, entrada.variants);
        } else {
            ejes = normalizarEjes(entrada.axes);
            if (!entrada.thisVariant) throw new BadRequestException('Indica qué variante es el producto que ya tienes (por ejemplo, Color: Rojo, Talla: M).');
            valoresDelActual = valoresDeVariante(entrada.thisVariant, ejes);
        }

        const nuevas = this.variantesValidas(entrada.variants, ejes);
        const claves = new Set<string>(existentes.map((p) => claveDeCombinacion(p.variantValues ?? {}, ejes)));
        if (valoresDelActual) claves.add(claveDeCombinacion(valoresDelActual, ejes));
        for (const v of nuevas) {
            if (claves.has(claveDeCombinacion(v.valores, ejes))) {
                throw new ConflictException(`Ya existe la variante ${etiquetaDe(v.valores, ejes)} en este producto.`);
            }
        }
        if (existentes.length + nuevas.length + (valoresDelActual ? 1 : 0) > MAX_VARIANTES) {
            throw new BadRequestException(`Un producto admite hasta ${MAX_VARIANTES} variantes.`);
        }

        const codigo = grupo?.parentSku ?? producto.sku;
        const skus = await this.resolverSkus(codigo, nuevas, ejes, ambito);
        // Un producto con variantes tiene UNA categoría por canal: las variantes nuevas nacen con la del grupo y no se categorizan aparte.
        const categoriasDelGrupo = categoriasDeConsenso(grupo ? existentes : [producto]);

        const grupoId = await this.dataSource.transaction(async (manager) => {
            let g = grupo;
            if (!g) {
                g = await this.guardar(manager, manager.create(ProductGroup, {
                    name: producto.name, parentSku: producto.sku, axes: ejes,
                    owner: { id: ambito.userId } as any, store: { id: ambito.storeId } as any,
                }), producto.sku);
                // El producto pasa a ser la primera variante; si aún no tenía tienda, la toma ahora.
                try {
                    await manager.update(Product, producto.id, { group: { id: g.id }, variantValues: valoresDelActual, ...(producto.store ? {} : { store: { id: ambito.storeId } }) } as any);
                } catch (error: any) {
                    if (error?.code === '23505') throw new ConflictException(`Ya existe otro producto con el SKU "${producto.sku}" en esta tienda.`);
                    throw error;
                }
            } else if (JSON.stringify(g.axes) !== JSON.stringify(ejes)) {
                await manager.update(ProductGroup, g.id, { axes: ejes } as any);
            }
            for (let i = 0; i < nuevas.length; i++) {
                await this.guardarVariante(manager, g, nuevas[i], skus[i], ejes, {
                    name: g.name, description: producto.description, category: producto.category,
                    subCategory: producto.subCategory, targetMarketplaces: producto.targetMarketplaces, categoriasDeCanal: categoriasDelGrupo,
                }, ambito);
            }
            return g.id;
        });
        return this.obtener(grupoId, ambito);
    }

    // ─────────────────────────────────────────────────────────────
    // Lo común de un grupo
    // ─────────────────────────────────────────────────────────────

    /**
     * Guarda en TODAS las variantes lo que es común a un grupo: la descripción original, la categoría, la subcategoría y los
     * marketplaces destino. El nombre, el SKU, el precio, el stock y las fotos son de cada variante y no se tocan.
     * Solo se aplica lo que viene; lo vacío no borra nada (igual que al editar un producto suelto).
     */
    async actualizarGeneral(
        grupoId: string,
        entrada: { description?: string; category?: string; subCategory?: string; targetMarketplaces?: string[] },
        ambito: AmbitoDeGrupo,
    ): Promise<{ saved: true; variantes: number }> {
        const grupo = await this.groupRepository.findOne({ where: { id: grupoId }, relations: { store: true, owner: true } });
        const esDeLaTienda = !!grupo && (grupo.store?.id === ambito.storeId || (!grupo.store && grupo.owner?.id === ambito.userId));
        if (!grupo || !esDeLaTienda) throw new NotFoundException('Grupo no encontrado');

        const cambios: Partial<Product> = {};
        const descripcion = entrada.description?.trim();
        if (entrada.description !== undefined && !descripcion) throw new BadRequestException('La descripción no puede quedar vacía.');
        if (descripcion) cambios.description = descripcion;
        if (entrada.category?.trim()) cambios.category = entrada.category.trim();
        if (entrada.subCategory?.trim()) cambios.subCategory = entrada.subCategory.trim();
        if (entrada.targetMarketplaces?.length) cambios.targetMarketplaces = [...new Set(entrada.targetMarketplaces)];
        if (!Object.keys(cambios).length) throw new BadRequestException('No hay nada común que guardar.');

        const variantes = await this.productRepository.find({ where: { group: { id: grupo.id } }, select: { id: true } });
        if (!variantes.length) throw new NotFoundException('El grupo no tiene variantes.');
        await this.productRepository.update(variantes.map((v) => v.id), cambios as any);
        return { saved: true, variantes: variantes.length };
    }

    // ─────────────────────────────────────────────────────────────
    // Consultar un grupo
    // ─────────────────────────────────────────────────────────────

    async obtener(grupoId: string, ambito: AmbitoDeGrupo): Promise<VistaDeGrupo> {
        const grupo = await this.groupRepository.findOne({ where: { id: grupoId }, relations: { store: true, owner: true } });
        const esDeLaTienda = !!grupo && (grupo.store?.id === ambito.storeId || (!grupo.store && grupo.owner?.id === ambito.userId));
        if (!grupo || !esDeLaTienda) throw new NotFoundException('Grupo no encontrado');

        const variantes = await this.productRepository.find({ where: { group: { id: grupo.id } }, order: { createdAt: 'ASC' } });
        return {
            id: grupo.id,
            name: grupo.name,
            parentSku: grupo.parentSku,
            axes: grupo.axes,
            variants: variantes.map((p) => ({
                id: p.id,
                sku: p.sku,
                name: p.name,
                price: p.price != null ? Number(p.price) : null,
                stock: p.stock,
                variantValues: p.variantValues ?? null,
                images: (p.images ?? []).map((i) => i.url),
            })),
        };
    }

    // ─────────────────────────────────────────────────────────────
    // Piezas internas
    // ─────────────────────────────────────────────────────────────

    /** Valida las variantes de la entrada contra los ejes y que no repitan combinación entre sí. */
    private variantesValidas(entrada: unknown, ejes: EjeDeVariacion[]): { valores: ValoresDeVariante; original: VarianteEntrada }[] {
        if (!Array.isArray(entrada) || !entrada.length) throw new BadRequestException('Indica al menos una variante.');
        if (entrada.length > MAX_VARIANTES) throw new BadRequestException(`Un producto admite hasta ${MAX_VARIANTES} variantes.`);
        const vistas = new Set<string>();
        return entrada.map((v: VarianteEntrada) => {
            const valores = valoresDeVariante(v?.values, ejes);
            const clave = claveDeCombinacion(valores, ejes);
            if (vistas.has(clave)) throw new BadRequestException(`La variante ${etiquetaDe(valores, ejes)} está repetida.`);
            vistas.add(clave);
            if (v?.price != null && !(Number(v.price) >= 0)) throw new BadRequestException(`El precio de ${etiquetaDe(valores, ejes)} no es válido.`);
            if (v?.stock != null && !(Number.isInteger(Number(v.stock)) && Number(v.stock) >= 0)) throw new BadRequestException(`El stock de ${etiquetaDe(valores, ejes)} debe ser un entero.`);
            return { valores, original: v };
        });
    }

    /** Si una variante usa un valor que el eje aún no tiene (en un grupo existente), el eje lo incorpora. */
    private ampliarEjes(actuales: EjeDeVariacion[], variantes: VarianteEntrada[]): EjeDeVariacion[] {
        const ejes = actuales.map((e) => ({ name: e.name, values: [...e.values] }));
        for (const v of variantes) {
            const origen = (v?.values ?? {}) as Record<string, unknown>;
            for (const eje of ejes) {
                const clave = Object.keys(origen).find((k) => normalizar(k) === normalizar(eje.name));
                const dado = clave !== undefined ? String(origen[clave] ?? '').trim() : '';
                if (dado && !eje.values.some((x) => normalizar(x) === normalizar(dado))) eje.values.push(dado);
            }
            const nombresConocidos = new Set(ejes.map((e) => normalizar(e.name)));
            for (const k of Object.keys(origen)) {
                if (!nombresConocidos.has(normalizar(k))) throw new BadRequestException(`El eje "${k}" no existe en este producto: no se pueden añadir ejes nuevos a un producto con variantes.`);
            }
        }
        return ejes;
    }

    /** El código del grupo no puede ser el SKU de otro producto de la tienda (Falabella los agruparía por error). */
    private async codigoDeGrupoLibre(parentSku: string, ambito: AmbitoDeGrupo): Promise<void> {
        const existentes = await this.products.skusExistentes({ userId: ambito.userId, storeId: ambito.storeId }, [parentSku]);
        if (existentes.has(parentSku.toLowerCase())) {
            throw new ConflictException(`El código "${parentSku}" ya es el SKU de otro producto de esta tienda. Elige otro código para el grupo.`);
        }
    }

    /** SKU de cada variante: los escritos se respetan, los demás se generan sin chocar con los de la tienda. */
    private async resolverSkus(
        codigo: string,
        variantes: { valores: ValoresDeVariante; original: VarianteEntrada }[],
        ejes: EjeDeVariacion[],
        ambito: AmbitoDeGrupo,
    ): Promise<string[]> {
        const entradas = variantes.map((v) => ({ valores: v.valores, sku: v.original?.sku }));
        let ocupados = new Set<string>();
        for (let intento = 0; intento < 5; intento++) {
            const skus = asignarSkus(codigo, entradas, ejes, ocupados);
            const enBase = await this.products.skusExistentes({ userId: ambito.userId, storeId: ambito.storeId }, skus);
            const choques = skus.filter((s, i) => enBase.has(s.toLowerCase()) && !entradas[i].sku);
            const escritosOcupados = skus.find((s, i) => enBase.has(s.toLowerCase()) && !!entradas[i].sku);
            if (escritosOcupados) throw new ConflictException(`El SKU "${escritosOcupados}" ya está en uso en esta tienda. Cada variante necesita un SKU distinto.`);
            if (!choques.length) return skus;
            ocupados = new Set([...ocupados, ...enBase]);
        }
        throw new ConflictException('No se pudieron generar SKU libres para las variantes. Escríbelos a mano.');
    }

    private async guardarVariante(
        manager: EntityManager,
        grupo: ProductGroup,
        variante: { valores: ValoresDeVariante; original: VarianteEntrada },
        sku: string,
        ejes: EjeDeVariacion[],
        comun: { name: string; description?: string | null; category?: string | null; subCategory?: string | null; targetMarketplaces?: string[] | null; categoriasDeCanal?: Record<string, string> },
        ambito: AmbitoDeGrupo,
    ): Promise<Product> {
        const etiqueta = etiquetaDe(variante.valores, ejes);
        const imagenes = (variante.original?.images ?? []).filter((u) => typeof u === 'string' && u.trim()).slice(0, 8);
        const producto = manager.create(Product, {
            name: `${comun.name} - ${etiqueta}`.slice(0, 250),
            sku,
            description: (comun.description ?? '').trim() || comun.name,
            category: comun.category ?? undefined,
            subCategory: comun.subCategory ?? undefined,
            targetMarketplaces: comun.targetMarketplaces ?? undefined,
            // La categoría de cada canal que ya usa el grupo (falabella_category_id, ripley_category_id…).
            ...(comun.categoriasDeCanal && Object.keys(comun.categoriasDeCanal).length
                ? { marketplaceIds: Object.fromEntries(Object.entries(comun.categoriasDeCanal).map(([canal, id]) => [`${canal}_category_id`, id])) }
                : {}),
            price: variante.original?.price ?? undefined,
            stock: variante.original?.stock ?? 0,
            ...(variante.original?.salePrice != null ? {
                salePrice: variante.original.salePrice,
                saleStartDate: variante.original.saleStartDate ?? null,
                saleEndDate: variante.original.saleEndDate ?? null,
            } : {}),
            status: 'draft',
            owner: { id: ambito.userId } as any,
            store: { id: ambito.storeId } as any,
            group: { id: grupo.id } as any,
            variantValues: variante.valores,
            images: imagenes.map((url) => manager.create(ProductImage, { url })),
        } as any);
        return this.guardar(manager, producto as any, sku);
    }

    /** Guarda; si la base rechaza por repetido (otra carga a la vez), lo traduce a un mensaje claro. */
    private async guardar<T extends object>(manager: EntityManager, entidad: T, clave: string): Promise<T> {
        try {
            return await manager.save(entidad as any) as T;
        } catch (error: any) {
            if (error?.code === '23505') {
                throw new ConflictException(`"${clave}" ya está en uso en esta tienda. Cada producto y cada grupo necesitan un código distinto.`);
            }
            throw error;
        }
    }

    private async productoDelAmbito(id: string, ambito: AmbitoDeGrupo): Promise<Product> {
        const producto = await this.productRepository.findOne({ where: { id }, relations: { store: true, owner: true, group: true } });
        const esDeLaTienda = !!producto && (producto.store?.id === ambito.storeId || (!producto.store && producto.owner?.id === ambito.userId));
        if (!producto || !esDeLaTienda) throw new NotFoundException('Producto no encontrado');
        return producto;
    }
}
