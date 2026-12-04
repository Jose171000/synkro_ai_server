import { textoDeDatosConocidos } from './datos-conocidos';
import { datosParaRegenerar, descripcionParaLaIA } from './entrada-para-regenerar';
import { CategoriasBloqueadasService, CLAVE_CATEGORIA_RETIRADA } from '../categories/categorias-bloqueadas.service';
import { ListingLink } from '../sync/entities/listing-link.entity';
import { claveDeAjusteEspecifico, claveDeValor, guardarAjustes, opcionDeLaLista, unirAjustes, valorConAjuste } from '../products/ajustes-de-canal';
import { claseDeEje } from '../products/compatibilidad-variantes';
import { atributosConVariante } from '../products/titulos-de-variante';
import { mencionaOtroCanal } from './otro-canal';
import { opcionCercana } from '../common/opcion-cercana';
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Product } from '../products/entities/product.entity';
import { MarketplaceCategory } from '../categories/entities/marketplace-category.entity';
import { VectorSearchService } from '../categories/vector-search.service';
import { CategorySeederService } from '../categories/category-seeder.service';
import { SyncScope, SyncService } from '../sync/sync.service';
import { FalabellaApiService } from '../sync/falabella/falabella-api.service';
import { AiService } from './ai.service';
import { ChannelAttributesService } from './channel-attributes.service';
import { MAX_IMAGES, ProductVision, ProductVisionService } from './product-vision.service';
import { ATRIBUTOS_DE_SISTEMA, claveDeAtributo, esAtributoDeSistema, limiteDeLongitud } from '../sync/falabella/falabella-fields';
import { extraerUrlsDeImagen, quitarUrls } from './description-html';
import { huellaDeFotos, necesitaVision } from './vision-fotos';
import { marcaMasUsada } from '../products/contenido-de-grupo';
import { fotosParaIA } from '../products/fotos-para-ia';
import { textoDeEjes } from './ejes-de-variacion';
import { CampoGeneral, marcarComoIA } from '../sync/origen-de-datos';
import { conUsoIa } from './uso-ia/uso-ia';

export interface FalabellaPrepReport {
    sku?: string;
    listo: boolean;
    motivo?: string;
    category: { id: string; path: string; auto: boolean; /** alta: verificada; baja: conviene revisarla; manual: la eligió una persona */ confidence?: 'alta' | 'baja' | 'manual' } | null;
    /** Por qué la categoría necesita revisión, si la necesita. */
    categoryNote?: string;
    /** Las categorías más cercanas al producto, para elegir a mano cuando ninguna encajó del todo. */
    categoryOptions?: { id: string; path: string }[];
    brand: { value: string; replaced: boolean; original?: string };
    measures: { width: number | null; length: number | null; height: number | null; weight: number | null; estimated: boolean };
    estimatedAttributes: string[];
    /** Se redactó la descripción HTML estándar en este paso. */
    descriptionGenerated: boolean;
    /** Se intentó redactar la ficha HTML y la IA no respondió (ni en el reintento): se avisa en vez de dejarla vacía sin decir nada. */
    descriptionFailed?: boolean;
    /** Cuántos atributos de la categoría tienen valor tras este paso, de cuántos hay. */
    attributes: { filled: number; total: number };
}

/** Cuántas categorías cercanas se ofrecen cuando ninguna encajó del todo. */
const MAX_SUGERIDAS = 5;

/** Datos que la plataforma ya cubre por su cuenta al publicar en Falabella. */
const CUBIERTOS = ATRIBUTOS_DE_SISTEMA;

/** Campos de sistema (ya no se envían) con su nombre normalizado, para no mostrarlos como «estimados». */
const sistema = new Set([...ATRIBUTOS_DE_SISTEMA].map(claveDeAtributo));

const normalizar = (t: string) => t.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/**
 * Deja un producto listo para Falabella con un solo paso: elige su categoría, comprueba la marca contra el
 * catálogo, estima las medidas del paquete y completa los datos obligatorios de la categoría.
 * Todo lo que no vino del cliente queda marcado para que se pueda revisar.
 */
@Injectable()
export class FalabellaAutoPrepService implements OnModuleInit {
    private readonly logger = new Logger(FalabellaAutoPrepService.name);

    constructor(
        private readonly sync: SyncService,
        private readonly falabella: FalabellaApiService,
        private readonly ai: AiService,
        private readonly canales: ChannelAttributesService,
        private readonly vectores: VectorSearchService,
        private readonly seeder: CategorySeederService,
        @InjectRepository(Product)
        private readonly products: Repository<Product>,
        private readonly vision: ProductVisionService,
        @Optional() private readonly bloqueadas?: CategoriasBloqueadasService,
    ) { }

    /** Las categorías de Falabella más cercanas al producto: por significado primero y, si faltan, por palabras. */
    private async candidatasDe(nombre: string, descripcion: string, vision: ProductVision | null, creds: any): Promise<MarketplaceCategory[]> {
        let candidatas: MarketplaceCategory[] = [];
        try {
            const emb = await this.seeder.generateEmbedding(`${nombre} ${descripcion.slice(0, 300)}`);
            candidatas = await this.vectores.findSimilarCategories(emb, 'falabella', 8);
        } catch (error: any) {
            this.logger.warn(`Búsqueda por significado no disponible: ${error?.message}`);
        }
        if (candidatas.length < 3) {
            const palabras = [vision?.productType ?? '', ...(vision?.keywords ?? []), ...nombre.split(/\s+/)].filter(Boolean);
            candidatas = [...candidatas, ...(await this.canales.candidatasFalabella(creds, palabras))].slice(0, 25);
        }
        return candidatas;
    }

    private async admiteVariantes(scope: SyncScope, categoryId: string, connectionId: string): Promise<boolean> {
        try {
            return (await this.sync.falabellaCategoryVariants(scope, categoryId, connectionId)).admiteVariantes;
        } catch {
            return false;
        }
    }

    /** Una ficha que ya está publicada conserva su categoría. */
    private async tieneFichaEnFalabella(productId: string): Promise<boolean> {
        try {
            return !!(await this.products.manager.count(ListingLink, { where: { product: { id: productId }, marketplace: 'falabella', syncStatus: 'published' } }));
        } catch {
            return false;
        }
    }

    /** La categoría más cercana que admite variantes Y que la IA confirma que corresponde al producto (revisa hasta 8 candidatas). */
    private async categoriaQueAdmiteVariantes(
        scope: SyncScope, connectionId: string, creds: any, excluir: string[], nombre: string, descripcion: string, vision: ProductVision | null,
    ): Promise<{ id: string; path: string } | null> {
        const candidatas = await this.candidatasDe(nombre, descripcion, vision, creds);
        let revisadas = 0;
        for (const c of candidatas) {
            const id = String(c.categoryId);
            if (excluir.includes(id)) continue;
            if (++revisadas > 8) break;
            if (!(await this.admiteVariantes(scope, id, connectionId))) continue;
            const v = await this.ai.verificarCategoria(nombre, descripcion, vision, c.name);
            if (v.ok) return { id, path: c.name };
        }
        return null;
    }

    preparar(scope: SyncScope, productId: string, connectionId?: string, opciones: { regenerar?: boolean } = {}): Promise<FalabellaPrepReport> {
        return conUsoIa({ userId: scope.userId, operacion: 'preparar-falabella' }, () => this.prepararSinContexto(scope, productId, connectionId, opciones));
    }

    private async prepararSinContexto(scope: SyncScope, productId: string, connectionId?: string, opciones: { regenerar?: boolean } = {}): Promise<FalabellaPrepReport> {
        const product = await this.sync.findScopedProduct(scope, productId);
        const connection = await this.sync.resolveConnection(scope.storeId, 'falabella', connectionId);
        const creds = this.sync.credentialsOf(connection);

        let attrs: Record<string, any> = { ...((product.aiAttributes as any) || {}) };
        const ids: Record<string, any> = { ...((product.marketplaceIds as any) || {}) };
        const nombre = product.aiTitle || product.name;
        // Todo lo que ya se sabe (también lo importado de un canal): la descripción (en texto o la de su ficha HTML), la categoría de
        // su tienda y sus atributos. Con solo el nombre muchas veces no se puede categorizar.
        const textoPrevio = descripcionParaLaIA(product);
        const descripcion = [
            product.aiDescription || product.description || textoPrevio || nombre,
            product.category ? `Categoría en su tienda: ${product.category}` : '',
            textoDeDatosConocidos(datosParaRegenerar(product)),
        ].filter(Boolean).join('\n\n');
        let vision = (attrs.vision as ProductVision | undefined) ?? null;
        // Los campos que escribe la IA en este paso: la Ficha los muestra con su etiqueta hasta que una persona los edite.
        const marcasIA: CampoGeneral[] = [];
        const estimated = { measures: !!attrs.estimated?.measures, attributes: { ...(attrs.estimated?.attributes ?? {}) } as Record<string, string[]> };

        // ── Fotos: lo que se ve en ellas ──
        // Un producto que no nació con IA (por ejemplo, uno importado de un canal) no tiene guardado lo que muestran sus fotos. Se
        // analizan cuando nunca se hizo, cuando las fotos cambiaron desde el último análisis o cuando la persona pide rehacerlo.
        // Si el análisis falla se conserva lo que hubiera y se vuelve a intentar la próxima vez.
        // Un producto con variantes se analiza completo: una foto de cada variante (hasta el límite, sin repetir) y todos sus ejes.
        const { familia, textoEjes } = await this.deGrupo(scope, productId);
        const fotos = familia.length > 1 ? fotosParaIA(familia, MAX_IMAGES) : (product.images ?? []).map((i) => i.url).filter(Boolean);
        if (necesitaVision(attrs, fotos, opciones.regenerar)) {
            const nueva = await this.vision.analyze(fotos, { name: familia.length > 1 ? ((familia[0] as any).group?.name || product.name) : product.name, description: [quitarUrls(product.description), textoEjes].filter(Boolean).join('\n\n') });
            if (nueva) {
                vision = nueva;
                attrs.vision = nueva;
                attrs._visionFotos = huellaDeFotos(fotos);
                // Lo que se ve rellena la marca y el color solo si estaban vacíos.
                if (!String(attrs.brand ?? '').trim() && nueva.brand) { attrs.brand = nueva.brand; marcasIA.push('brand'); }
                if (!String(attrs.color ?? '').trim() && nueva.color) attrs.color = nueva.color;
            }
        }

        // ── Categoría ──
        // Las que Falabella ya rechazó para este producto no se vuelven a proponer.
        const descartadas: string[] = (attrs._categoriasMalas?.falabella ?? []).map(String);
        let categoryId = this.sync.categoriaFalabella(product);
        let categoriaAuto = false;
        // Las categorías que esta tienda no puede usar se saltan en silencio: se elige otra como si no existieran.
        const noHabilitadas = await this.bloqueadas?.idsDe(scope.storeId) ?? new Set<string>();
        descartadas.push(...noHabilitadas);
        if (categoryId && noHabilitadas.has(String(categoryId)) && !(await this.tieneFichaEnFalabella(productId))) {
            attrs[CLAVE_CATEGORIA_RETIRADA] = [...new Set([...(attrs[CLAVE_CATEGORIA_RETIRADA] ?? []).map(String), String(categoryId)])].slice(-10);
            delete ids.falabella_category_id;
            delete attrs.falabella_category_id;
            delete attrs._categoriaManual;
            delete attrs._categoriaVerificada;
            categoryId = undefined;
        }
        // Un producto con variantes tiene UNA categoría: si el grupo ya la tiene, esta variante la hereda y no se vuelve a categorizar.
        const familiaDeCategoria = await this.sync.familiaDe(scope, productId);
        if (!categoryId && familiaDeCategoria.length > 1) {
            const delGrupo = await this.sync.categoriaDeFamilia(familiaDeCategoria, 'falabella');
            if (delGrupo && !descartadas.includes(delGrupo)) {
                categoryId = delGrupo;
                ids.falabella_category_id = delGrupo;
                attrs._categoriaVerificada = delGrupo;
            }
        }
        let confianza: 'alta' | 'baja' | 'manual' | null = categoryId && String(attrs._categoriaManual) === String(categoryId) ? 'manual' : null;

        // Una categoría que aún nadie verificó (la puso la IA antes de esta comprobación) se revisa una vez.
        if (categoryId && confianza !== 'manual' && String(attrs._categoriaVerificada) !== String(categoryId)) {
            const ruta = (await this.falabella.getCategories(creds).catch((): { id: string; path: string }[] => [])).find((c) => c.id === String(categoryId))?.path;
            if (ruta) {
                const v = await this.ai.verificarCategoria(nombre, descripcion, vision, ruta);
                if (v.ok) attrs._categoriaVerificada = String(categoryId);
                else {
                    descartadas.push(String(categoryId));
                    delete ids.falabella_category_id;
                    delete attrs.falabella_category_id;
                    categoryId = undefined;
                }
            }
        }
        if (categoryId && confianza !== 'manual') confianza = attrs._categoriaDudosa ? 'baja' : 'alta';

        if (!categoryId) {
            const candidatas = await this.candidatasDe(nombre, descripcion, vision, creds);
            // Las candidatas más cercanas al producto (por significado), sin las que Falabella ya rechazó: sirven de sugerencia.
            const masCercanas = (excepto?: string) => candidatas
                .filter((c) => !descartadas.includes(String(c.categoryId)) && String(c.categoryId) !== excepto)
                .slice(0, MAX_SUGERIDAS)
                .map((c) => ({ id: String(c.categoryId), path: c.name }));
            const r = await this.ai.elegirCategoriaVerificada('falabella', nombre, descripcion, candidatas, {
                vision,
                excluir: descartadas,
                buscarMas: (palabras) => this.canales.candidatasFalabella(creds, palabras),
            });
            if (r.id) {
                categoryId = r.id;
                ids.falabella_category_id = r.id;
                categoriaAuto = true;
                // Se eligió UNA vez: el resto de variantes sin categoría (o aún sin publicar con otra) usan la misma.
                if (familiaDeCategoria.length > 1) await this.sync.unificarCategoriasDeFamilia(familiaDeCategoria, { canal: 'falabella', categoryId: r.id }).catch(() => undefined);
                attrs._categoriaVerificada = r.id;
                confianza = r.confianza === 'alta' ? 'alta' : 'baja';
                if (confianza === 'alta') delete attrs._categoriaDudosa;
                else attrs._categoriaDudosa = { id: r.id, motivo: r.motivo ?? 'revisa que la categoría sea la correcta', options: masCercanas(r.id) };
            } else {
                // Mejor no publicar que publicar en la categoría equivocada; se muestran las más cercanas para que una persona elija.
                attrs._categoriaDudosa = { id: null, motivo: r.motivo ?? 'ninguna categoría encaja con el producto', options: masCercanas() };
            }
        }
        if (!categoryId) delete attrs.falabella_category_id;

        // Un producto con variantes se publica agrupado si la categoría lo admite. La categoría que MEJOR ENCAJA con el producto es la
        // que manda y NO se cambia: si no admite variantes, se busca una parecida y verificada que sí y solo se RECOMIENDA a la persona
        // (queda en `_categoriaConVariantes`); si no hay ninguna razonable, cada variante saldrá como ficha suelta con aviso.
        delete attrs._categoriaConVariantes;
        if (categoryId && (await this.sync.familiaDe(scope, productId)).length > 1
            && !(await this.admiteVariantes(scope, String(categoryId), connection.id))) {
            const alternativa = await this.categoriaQueAdmiteVariantes(scope, connection.id, creds, [...descartadas, String(categoryId)], nombre, descripcion, vision);
            if (alternativa) {
                this.logger.log(`Categoría de Falabella para ${product.sku}: ${categoryId} no admite variantes; se recomienda ${alternativa.id} (${alternativa.path}) sin cambiarla.`);
                attrs._categoriaConVariantes = { falabella: { id: alternativa.id, path: alternativa.path } };
            }
        }

        // ── Marca: Falabella solo acepta las de su catálogo ──
        const original = String(attrs.brand ?? '').trim();
        let marca = original;
        let reemplazada = false;
        const indice = await this.falabella.brandsIndex(creds).catch(() => null);
        if (indice) {
            const canonica = indice.get(normalizar(original));
            if (canonica) marca = canonica;
            else if (normalizar(original) !== 'generico') {
                marca = 'GENERICO';
                reemplazada = !!original;
            }
        } else if (!marca) {
            marca = 'GENERICO';
        }
        // Una familia de variantes tiene UNA sola marca: si esta quedó en GENERICO pero otra variante ya tiene una marca válida del catálogo,
        // se usa esa; y la decidida se iguala en las variantes que aún no están en Falabella (las publicadas no se tocan).
        if (indice && familia.length > 1 && normalizar(marca) === 'generico') {
            const validas = familia.filter((p) => p.id !== product.id)
                .map((p) => indice.get(normalizar(String((p.aiAttributes as any)?.brand ?? ''))))
                .filter((m): m is string => !!m && normalizar(m) !== 'generico');
            marca = marcaMasUsada(validas) ?? marca;
        }
        attrs.brand = marca || 'GENERICO';
        if (familia.length > 1) {
            const r = await this.sync.igualarContenidoDeFamilia(familia, product.id, { brand: attrs.brand }).catch(() => null);
            if (r?.publicadasDistintas.length) this.logger.warn(`Marca ${attrs.brand} del grupo de ${product.sku}: ${r.publicadasDistintas.length} variante(s) ya publicada(s) tienen otra y no se cambiaron.`);
        }

        // ── Medidas del paquete ──
        if ([product.packageWidth, product.packageLength, product.packageHeight, product.packageWeight].some((v) => v == null)) {
            const paquete = await this.ai.estimarPaquete(`${product.name}. ${product.description ?? ''}`, nombre, vision);
            if (paquete) {
                product.packageWidth ??= paquete.width;
                product.packageLength ??= paquete.length;
                product.packageHeight ??= paquete.height;
                product.packageWeight ??= paquete.weight;
                estimated.measures = true;
            }
        }

        // ── Datos obligatorios de la categoría ──
        let estimadosAhora: string[] = [];
        let totalAtributos = 0;
        let llenos = 0;
        if (categoryId) {
            // Todos los atributos de la categoría: los obligatorios y los que suben la calidad del contenido.
            const requisitos = await this.canales.requisitos('falabella', String(categoryId), undefined, { titulo: nombre, palabras: [] }, creds, { todos: true });
            // Vacío, o con un valor que no está en la lista cerrada de Falabella (un color «Nude» cuando su lista no lo tiene):
            // en ambos casos la IA elige una opción válida mirando el producto y las fotos. Si la persona ya confirmó el ajuste, se respeta.
            const sinValorValido = (a: { name: string; label?: string; options?: string[] }) => {
                const v = this.sync.buscarAtributo(attrs, a.name);
                if (v === null || v === undefined || String(v).trim() === '') return true;
                // Un texto escrito para otro canal («…políticas de Mercado Libre») no vale aquí: la IA lo vuelve a decidir.
                if (mencionaOtroCanal(v, 'falabella')) return true;
                if (!a.options?.length) return false;
                return valorConAjuste({ canal: 'falabella', atributos: attrs, atributo: a.label || a.name, valor: String(v), opciones: a.options, automatico: (x, o) => opcionCercana(x.trim(), o) }) === undefined;
            };
            const faltantes = (requisitos ?? []).filter((a) => sinValorValido(a as any));
            if (faltantes.length) {
                const r = await this.ai.completarAtributos(nombre, [descripcion, textoEjes].filter(Boolean).join('\n\n'), faltantes, { marca: attrs.brand, color: attrs.color }, this.contextoDe(product, attrs, vision));
                // Si ya había una clave equivalente (color / Color) con un valor inválido, el valor nuevo la reemplaza (no se queda la vieja).
                const clave = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
                const nuevas = new Set(Object.keys(r.values).map(clave));
                attrs = { ...Object.fromEntries(Object.entries(attrs).filter(([k]) => !nuevas.has(clave(k)))), ...r.values };
                estimadosAhora = r.estimated;
                estimated.attributes.falabella = [...new Set([...(estimated.attributes.falabella ?? []), ...r.estimated])];
            }
            totalAtributos = (requisitos ?? []).length;
            llenos = (requisitos ?? []).filter((a) => {
                const v = this.sync.buscarAtributo(attrs, a.name);
                return v !== null && v !== undefined && String(v).trim() !== '';
            }).length;
        }

        // ── Descripción HTML estándar de la agencia ──
        // Va al final: así la redacción ya cuenta con la marca verificada, las medidas y los atributos que se acaban de completar.
        // Usa lo que escribió el cliente, el texto que ya tenga el producto, los atributos, lo que muestran las fotos y los GIFs
        // o imágenes cuyos enlaces pegó en el nombre o la descripción.
        let descripcionGenerada = false;
        let descripcionFallida = false;
        if (opciones.regenerar) delete attrs.descriptionHtml;
        // La ficha HTML es común a todo el grupo: si otra variante ya la tiene, esta usa la misma (y su texto) en vez de redactar otra distinta.
        if (!attrs.descriptionHtml && familia.length > 1) {
            const donante = familia.find((p) => p.id !== product.id && String((p.aiAttributes as any)?.descriptionHtml ?? '').trim());
            if (donante) {
                attrs.descriptionHtml = (donante.aiAttributes as any).descriptionHtml;
                if (!String(product.aiDescription ?? '').trim() && donante.aiDescription) product.aiDescription = donante.aiDescription;
            }
        }
        if (!attrs.descriptionHtml) {
            const ficha = await this.ai.generarDescripcionHtml({
                nombre,
                // Al volver a redactar, la ficha anterior ya se quitó: si no había texto guardado, se parte del de esa ficha.
                textoCliente: this.textoConocido(product) || textoPrevio.slice(0, 4000),
                vision,
                atributos: attrs,
                imagenesDelProducto: (product.images ?? []).map((i) => i.url).filter(Boolean),
                urlsDelCliente: extraerUrlsDeImagen(`${product.name} ${product.description ?? ''}`),
            });
            if (!ficha) descripcionFallida = true;
            if (ficha) {
                attrs.descriptionHtml = ficha.html;
                marcasIA.push('descriptionHtml');
                descripcionGenerada = true;
                // La descripción en texto (Mercado Libre y canales sin HTML) sale del mismo contenido: se redacta si el producto no tiene
                // una (la que trajo un canal o escribió una persona no se pisa) o si la persona pidió volver a redactar.
                if (ficha.texto && (opciones.regenerar || !String(product.aiDescription ?? '').trim())) { product.aiDescription = ficha.texto; marcasIA.push('aiDescription'); }
                // Un título de 20 a 100 caracteres: Falabella baja la calidad de los más largos.
                if (opciones.regenerar || !product.aiTitle || product.aiTitle.length > 100) { product.aiTitle = this.sync.nombreParaFalabella(ficha.title); marcasIA.push('aiTitle'); }
            }
        }

        // Lo recién redactado (ficha HTML y texto) es de todo el grupo: se iguala en las variantes que aún no están en Falabella.
        if (descripcionGenerada && familia.length > 1) {
            await this.sync.igualarContenidoDeFamilia(familia, product.id, {
                descriptionHtml: String(attrs.descriptionHtml ?? ''),
                aiDescription: String(product.aiDescription ?? ''),
            }).catch(() => null);
        }

        // ── Colores de la variante que Falabella no tiene en su lista ──
        const atributosCategoria = categoryId ? await this.falabella.getCategoryAttributes(creds, categoryId).catch(() => []) : [];
        attrs = await this.ajustarColores(product, attrs, familia, atributosCategoria, nombre);

        product.marketplaceIds = ids as any;
        // Una marca que acabó siendo GENERICO ya no es algo que la IA haya aportado.
        const sinMarcaGenerica = normalizar(String(attrs.brand ?? '')) === 'generico' ? marcasIA.filter((c) => c !== 'brand') : marcasIA;
        product.aiAttributes = { ...marcarComoIA(attrs, sinMarcaGenerica), estimated };
        await this.products.save(product);

        // ── ¿Ya puede salir? Con las mismas reglas de la publicación real ──
        const validacion = this.sync.toFalabellaInput(product, 'active', atributosCategoria);
        const path = categoryId
            ? (await this.falabella.getCategories(creds).catch((): { id: string; path: string }[] => [])).find((c) => c.id === String(categoryId))?.path ?? `Categoría ${categoryId}`
            : null;

        const sinCategoria = !categoryId;
        return {
            sku: product.sku,
            listo: !('reason' in validacion),
            motivo: sinCategoria
                ? `no se encontró una categoría de Falabella que encaje con este producto (${attrs._categoriaDudosa?.motivo ?? 'sin candidatas'}). Elígela en la Ficha`
                : 'reason' in validacion ? validacion.reason : undefined,
            category: categoryId ? { id: String(categoryId), path: path!, auto: categoriaAuto, confidence: confianza ?? 'alta' } : null,
            ...(attrs._categoriaDudosa ? { categoryNote: String(attrs._categoriaDudosa.motivo) } : {}),
            ...(attrs._categoriaDudosa?.options?.length ? { categoryOptions: attrs._categoriaDudosa.options as { id: string; path: string }[] } : {}),
            brand: { value: attrs.brand, replaced: reemplazada, ...(reemplazada ? { original } : {}) },
            measures: {
                width: product.packageWidth, length: product.packageLength, height: product.packageHeight, weight: product.packageWeight,
                estimated: estimated.measures,
            },
            estimatedAttributes: (estimated.attributes.falabella ?? estimadosAhora).filter((n) => !sistema.has(claveDeAtributo(n))),
            descriptionGenerated: descripcionGenerada,
            ...(descripcionFallida ? { descriptionFailed: true } : {}),
            attributes: { filled: llenos, total: totalAtributos },
        };
    }

    /** Lo que la IA ya decidió para un color de un grupo: sus tallas se preparan a la vez y todas deben salir con lo mismo. */
    private readonly coloresDecididos = new Map<string, Promise<string | null>>();

    /**
     * Un color de variante que no está en una lista de Falabella («Camel» en «Color básico»): la IA elige la opción de ESA lista,
     * una vez por color, y queda como ajuste SOLO de Falabella. El color escrito no cambia en Synkro ni en los demás canales.
     * Un ajuste que ya confirmó una persona (o que ya tiene otra talla del grupo) manda.
     */
    private async ajustarColores(product: any, attrs: Record<string, any>, familia: any[], campos: any[], nombre: string): Promise<Record<string, any>> {
        if (!product.variantValues) return attrs;
        let salida = attrs;
        for (const campo of campos ?? []) {
            const atributo: string = campo.label || campo.name;
            if (!campo.options?.length || claseDeEje(atributo) !== 'color') continue;
            const bruto = this.sync.buscarAtributo(atributosConVariante(salida, product.variantValues), campo.name);
            const valor = String(bruto ?? '').trim();
            if (!valor) continue;
            if (valorConAjuste({ canal: 'falabella', atributos: salida, atributo, valor, opciones: campo.options, automatico: (x, o) => opcionCercana(x.trim(), o) }) !== undefined) continue;

            const clase = claveDeAjusteEspecifico('color', atributo);
            const delGrupo = unirAjustes(familia.map((p) => p.aiAttributes), 'falabella')[clase]?.[claveDeValor(valor)];
            let opcion = opcionDeLaLista(delGrupo, campo.options);
            if (!opcion) {
                const clave = [(familia[0] as any)?.group?.id ?? product.id, clase, claveDeValor(valor), campo.options.join('|')].join('#');
                let decision = this.coloresDecididos.get(clave);
                if (!decision) {
                    if (this.coloresDecididos.size >= 500) this.coloresDecididos.clear();
                    decision = Promise.resolve(this.ai.sugerirOpcionesDeLista({
                        canal: 'Falabella', producto: nombre, dato: atributo.replace(/\s*variant$/i, '').trim(), opciones: campo.options,
                        valores: [{ valor, imagen: product.images?.find((i: any) => i.url)?.url ?? null }],
                    })).then((r) => r?.[0]?.opcion ?? null).catch(() => null);
                    this.coloresDecididos.set(clave, decision);
                }
                opcion = await decision;
                // Sin respuesta no se recuerda nada: la próxima preparación vuelve a preguntar.
                if (!opcion) this.coloresDecididos.delete(clave);
            }
            if (opcion) salida = guardarAjustes(salida, 'falabella', [{ clase, valor, opcion }]);
        }
        return salida;
    }

    onModuleInit() {
        // Cuando la página pública de Falabella no da los ejes de una familia de variantes, la IA los propone (y se comprueban).
        this.sync.proponerEjesConIA = (fichas) => this.ai.proponerEjesDeVariacion(fichas);
        this.sync.elegirCategoriaMeliConIA = (product) => this.ai.elegirCategoriaMeli(
            product.aiTitle || product.name,
            [descripcionParaLaIA(product), product.category ? `Categoría en su tienda: ${product.category}` : ''].filter(Boolean).join('\n\n'),
            product.aiTitle || product.name,
            (product.aiAttributes as any)?.vision ?? null,
        );
        this.sync.coloresConIA = (familias) => this.vision.coloresDeFotos(familias);
        this.sync.categoriaWooConIA = (entrada) => this.vision.elegirCategoriaDeLista(entrada);
        this.sync.alAprobarseUnaFicha = async (product) => {
            const categoria = this.sync.categoriaFalabella(product);
            if (!categoria) return;
            const vision = ((product.aiAttributes as any)?.vision as ProductVision | undefined) ?? null;
            await this.canales.confirmarCategoria('falabella', String(categoria), {
                titulo: product.aiTitle || product.name,
                palabras: [vision?.productType ?? '', ...(vision?.keywords ?? [])].filter(Boolean),
            });
        };
    }

    /**
     * Lo que ya se sabe del producto en texto: lo que escribió el cliente (sin enlaces) y la descripción en texto que tenga
     * guardada (la que redactó la IA o la que trajo un canal). Si una contiene a la otra no se repite.
     */
    private textoConocido(product: any): string {
        const propio = quitarUrls(product.description);
        const guardado = quitarUrls(product.aiDescription);
        const texto = !guardado ? propio
            : (!propio || guardado.includes(propio)) ? guardado
            : propio.includes(guardado) ? propio
            : `${propio}\n\n${guardado}`;
        return texto.slice(0, 4000);
    }

    /** Si el producto es parte de un grupo de variantes: sus miembros y el texto de sus ejes (Color: Beige, Vino…) para la IA. */
    private async deGrupo(scope: SyncScope, productId: string): Promise<{ familia: any[]; textoEjes: string }> {
        const familia = await this.sync.familiaDe(scope, productId);
        const ejes = familia.length > 1 ? (familia[0] as any).group?.axes : undefined;
        return { familia, textoEjes: ejes?.length ? textoDeEjes(ejes) : '' };
    }

    /** Todo lo que se sabe del producto, para que la IA llene los atributos con la mayor información posible. */
    private contextoDe(product: any, attrs: Record<string, any>, vision: any) {
        const medidas = [product.packageWidth, product.packageLength, product.packageHeight].every((v) => v != null)
            ? `${product.packageWidth} x ${product.packageLength} x ${product.packageHeight} cm, ${product.packageWeight ?? '?'} kg`
            : undefined;
        return { textoCliente: this.textoConocido(product), vision, medidas };
    }

    /**
     * Valores sugeridos para TODOS los atributos de una categoría de Falabella, sin guardar nada. Sirve al elegir
     * o cambiar la categoría: los campos aparecen ya llenos con lo que se pudo sacar del producto.
     */
    async sugerirAtributos(scope: SyncScope, productId: string, categoryId: string, connectionId?: string) {
        const product = await this.sync.findScopedProduct(scope, productId);
        const connection = await this.sync.resolveConnection(scope.storeId, 'falabella', connectionId);
        const creds = this.sync.credentialsOf(connection);
        const attrs: Record<string, any> = { ...((product.aiAttributes as any) || {}) };
        const vision = (attrs.vision as ProductVision | undefined) ?? null;
        const { textoEjes } = await this.deGrupo(scope, productId);

        const definiciones = (await this.falabella.getCategoryAttributes(creds, categoryId)).filter((a) => !esAtributoDeSistema(a));
        const actuales: Record<string, string> = {};
        const faltantes = [] as { name: string; description: string; example: string; isRequired: boolean; options?: string[] }[];
        for (const a of definiciones) {
            const v = this.sync.buscarAtributo(attrs, a.name);
            if (v !== null && v !== undefined && String(v).trim() !== '' && !mencionaOtroCanal(v, 'falabella')) {
                // En una lista cerrada, un valor que Falabella no tiene («Leopardo» como color) no cuenta como completo:
                // la IA elige una opción válida (o queda vacío para que la persona la elija), nunca se muestra el inválido como bueno.
                const valido = !a.options?.length
                    || valorConAjuste({ canal: 'falabella', atributos: attrs, atributo: a.label || a.name, valor: String(v), opciones: a.options, automatico: (x, o) => opcionCercana(x.trim(), o) }) !== undefined;
                if (valido) {
                    actuales[a.name] = String(v);
                    continue;
                }
            }
            faltantes.push({
                name: a.name,
                description: [a.label || a.name, a.description].filter(Boolean).join(' — '),
                example: a.options?.[0] ?? '',
                isRequired: a.isMandatory,
                ...(a.options?.length ? { options: a.options } : {}),
                ...(!a.options?.length && limiteDeLongitud(a, attrs) ? { maxLength: limiteDeLongitud(a, attrs) } : {}),
            });
        }

        const r = await this.ai.completarAtributos(
            product.aiTitle || product.name,
            [product.aiDescription || product.description || product.name, textoEjes].filter(Boolean).join('\n\n'),
            faltantes.slice(0, 80),
            { marca: attrs.brand, color: attrs.color },
            this.contextoDe(product, attrs, vision),
        );
        return {
            values: { ...actuales, ...r.values },
            estimated: r.estimated,
            filled: Object.keys(r.values).length,
            total: definiciones.length,
            /** Si la IA falló o no devolvió nada, el motivo: la pantalla lo muestra en vez de un «0 de N» sin explicación. */
            iaError: faltantes.length ? r.error : undefined,
        };
    }

    /**
     * Pone al día una ficha que ya está en Falabella, en dos acciones separadas para que la persona vea lo que
     * generó la IA antes de que llegue al canal (lo que el canal ya tenía puede ser información precisa):
     *  - por defecto solo PREPARA: vuelve a completar lo que falte (atributos, medidas, descripción) y lo guarda en
     *    Synkro, sin enviar nada. Con `regenerar` la IA vuelve a redactar el nombre y la descripción.
     *  - con `enviar` manda a Falabella el nombre, la descripción, la marca y los atributos que tenga el producto
     *    ahora, sin pasar otra vez por la IA: sale exactamente lo que la persona revisó.
     */
    async actualizarEnFalabella(scope: SyncScope, productId: string, opciones: { regenerar?: boolean; connectionId?: string; enviar?: boolean } = {}) {
        if (opciones.enviar) {
            const envio = await this.sync.updateFalabellaContent(scope, productId, opciones.connectionId);
            return { ...envio, sent: true as const };
        }
        const reporte = await this.preparar(scope, productId, opciones.connectionId, { regenerar: opciones.regenerar });
        return {
            message: 'Listo en Synkro: no se envió nada a Falabella. Revisa la ficha del producto y, si está bien, pulsa «Enviar a Falabella».',
            sent: false as const,
            report: reporte,
        };
    }
}
