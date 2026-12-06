import { fichaSinSku, porSku } from './fichas-sin-sku';
import { acortarALoPermitido, notaDeLargo } from './largos-de-atributos';
import { Injectable, BadRequestException, InternalServerErrorException, Optional } from '@nestjs/common';
import { CategoriasBloqueadasService } from '../categories/categorias-bloqueadas.service';
import { GenerateListingsDto } from './dto/generate-listings.dto';
import { MARKETPLACE_PROMPT_RULES } from './marketplace.constants';
import { VectorSearchService } from '../categories/vector-search.service';
import { CategorySeederService } from '../categories/category-seeder.service';
import { MarketplaceCategory, CategoryAttribute } from '../categories/entities/marketplace-category.entity';
import { ProductVisionService, ProductVision } from './product-vision.service';
import { ChannelAttributesService } from './channel-attributes.service';
import { opcionCercana } from '../common/opcion-cercana';
import { mencionaOtroCanal } from './otro-canal';
import { ajustarAtributosDeRipley, conOpcionesParaLaIa } from './ripley-atributos';
import { textoDeDatosConocidos } from './datos-conocidos';
import { EjeParaIA, textoDeEjes } from './ejes-de-variacion';
import { elegirImagenes, extraerUrlsDeImagen, normalizarContenido, quitarUrls, renderDescripcionHtml, textoPlanoDeContenido } from './description-html';
import { soloElNumero } from '../sync/falabella/falabella-fields';
import { medidasQueFaltan } from '../sync/meli/unidades-meli';
import { FalabellaCategoryImportService } from '../categories/falabella-category-import.service';
import { IntercorpCategoryImportService } from '../categories/intercorp-category-import.service';
import { modeloDeepseek } from './modelo-deepseek';
import OpenAI from 'openai';
import { conUsoIa, medirUso } from './uso-ia/uso-ia';

@Injectable()
export class AiService {
  private openai: OpenAI;

  constructor(
    private readonly vectorSearchService: VectorSearchService,
    private readonly categorySeederService: CategorySeederService,
    private readonly vision: ProductVisionService,
    private readonly channelAttributes: ChannelAttributesService,
    private readonly falabellaImport: FalabellaCategoryImportService,
    @Optional() private readonly bloqueadas?: CategoriasBloqueadasService,
    @Optional() private readonly intercorpImport?: IntercorpCategoryImportService,
  ) {
    this.openai = medirUso(new OpenAI({
      baseURL: 'https://api.deepseek.com',
      apiKey: process.env.DEEPSEEK_API_KEY,
    }), 'deepseek');
  }

  /**
   * ORCHESTRATOR: generateProductContent
   * Orchestrates Phase A and Phase B to generate the final listings using DeepSeek.
   */
  public generateProductContent(dto: Parameters<AiService['generarContenidoDelProducto']>[0]) {
    // Todo lo que la IA gasta en este producto (fotos, categorías, ficha, medidas) se anota a su dueño como una sola ejecución.
    return conUsoIa({ userId: dto.userId, operacion: 'generar-producto' }, () => this.generarContenidoDelProducto(dto));
  }

  public async generarContenidoDelProducto(dto: {
    name: string, description: string, category?: string, subcategory?: string, targetMarketplaces: string[], tone?: string,
    /** Fotos del producto: la IA las mira para completar lo que el cliente no escribió. */
    imageUrls?: string[],
    /** Dueño de la cuenta: permite consultar a sus canales qué exige cada categoría. */
    userId?: string,
    /** Tienda del producto: no se le asigna una categoría que esa tienda no puede usar. */
    storeId?: string,
    /** Modo masivo: se estima todo lo que falte (datos obligatorios y medidas) para poder publicar sin revisión. */
    estimar?: boolean,
    /** Producto con variantes: los ejes y sus valores (Color: Beige, Vino…) para que la IA trate el grupo como una sola publicación. */
    ejes?: EjeParaIA[],
    /** Lo que el producto ya sabe de sí mismo (material, capacidad, medidas…): dato de partida, no se contradice. */
    datosConocidos?: Record<string, string>,
    /** Ficha HTML general que el producto ya tiene: se reutiliza tal cual en vez de generar otra (es información general, igual para todos los canales). */
    htmlExistente?: string | null,
    /** Categorías que el producto YA tiene por canal ({ falabella: '3223', ripley: 'R14…' }): no se reclasifican, solo se usan para pedir los atributos. */
    categoriasElegidas?: Record<string, string>,
    /** Redactar la ficha HTML general aunque el producto no apunte (aún) a un canal que la use: es información general y se reutiliza después. */
    incluirHtml?: boolean,
  }) {
    let categoryRequirements: Record<string, CategoryAttribute[]> = {};
    let catJson: any = {};
    // Resultado de verificar la categoría elegida en cada canal (hoy solo Falabella).
    const categoryChecks: Record<string, { id: string | null; confianza: string; motivo?: string; ruta?: string }> = {};

    // Los enlaces de imágenes o GIFs que el cliente pegó en su descripción van a la ficha HTML, no al texto que redacta la IA.
    const urlsDelCliente = extraerUrlsDeImagen(`${dto.name ?? ''} ${dto.description ?? ''}`);
    dto = { ...dto, name: quitarUrls(dto.name), description: [quitarUrls(dto.description), textoDeEjes(dto.ejes), textoDeDatosConocidos(dto.datosConocidos)].filter(Boolean).join('\n\n') };

    // PHASE 0: las fotos. Todo lo que se ve (tipo, color, material, marca) deja de depender de lo que escriba el cliente.
    const vision: ProductVision | null = dto.imageUrls?.length
      ? await this.vision.analyze(dto.imageUrls, { name: dto.name, description: dto.description })
      : null;
    const textoDelCliente = [dto.name, dto.description].filter(Boolean).join('. ');
    const enriquecido = this.combinarConVision(dto.name, dto.description, vision);
    // Sin texto y sin poder leer las fotos no hay de dónde sacar el producto: se pide más información.
    if (!enriquecido.name && !enriquecido.description) {
      throw new BadRequestException('No se pudo identificar el producto. Escribe una breve descripción o sube fotos más claras.');
    }
    dto = { ...dto, name: enriquecido.name, description: enriquecido.description };

    // Una categoría ya guardada no se reabre: la IA solo rellena. Por canal: si Ripley ya tiene la suya y Falabella no, solo se busca la de Falabella.
    const elegidas: Record<string, string> = Object.fromEntries(Object.entries(dto.categoriasElegidas ?? {}).map(([m, id]) => [m.toLowerCase(), String(id)]));
    const yaElegida = (m: string) => !!elegidas[m.toLowerCase()];
    const sinElegir = dto.targetMarketplaces.filter(m => !yaElegida(m));

    try {
      // PHASE A: Vector Search + LLM Categorization
      // Step 1: Get the embedding for the product text
      const productText = [dto.name, dto.description, vision?.productType, ...(vision?.keywords ?? [])].filter(Boolean).join(' ');
      const productEmbedding = await this.categorySeederService.generateEmbedding(productText);

      // Intercorp: si sus categorías todavía no están guardadas, se traen ahora (solo la primera vez).
      if (sinElegir.map(m => m.toLowerCase()).includes('intercorp') && dto.userId && this.intercorpImport) {
        await this.intercorpImport.asegurarImportadas(dto.userId);
      }

      // Step 2: For each marketplace, find the top 5 most semantically similar categories
      const categoriesPerMarketplace: Record<string, MarketplaceCategory[]> = {};
      for (const marketplace of sinElegir) {
        const topCategories = await this.vectorSearchService.findSimilarCategories(
          productEmbedding,
          marketplace,
          // De Mercado Libre se piden más: parte de lo guardado son ejemplos de otro país que se descartan.
          marketplace.toLowerCase() === "mercadolibre" ? 20 : ['ripley', 'intercorp'].includes(marketplace.toLowerCase()) ? 8 : 5,
        );
        // Las categorías de ejemplo de Mercado Libre son de otro país: solo valen las del sitio configurado.
        const sitio = process.env.MELI_SITE_ID || 'MPE';
        categoriesPerMarketplace[marketplace.toLowerCase()] = marketplace.toLowerCase() === 'mercadolibre'
          ? topCategories.filter(c => c.categoryId.startsWith(sitio)).slice(0, 5)
          : topCategories;
      }

      // Falabella: sin categorías guardadas la IA no tenía de dónde elegir. Se piden al árbol de Falabella en
      // vivo (con las palabras del producto) y, en segundo plano, se importan todas para la próxima vez.
      if (sinElegir.map(m => m.toLowerCase()).includes('falabella') && dto.userId
        && (categoriesPerMarketplace['falabella']?.length ?? 0) < 3) {
        void this.falabellaImport.asegurarImportadas(dto.userId);
        const creds = await this.channelAttributes.credencialesDe(dto.userId).catch(() => null);
        if (creds) {
          const palabras = [vision?.productType ?? '', ...(vision?.keywords ?? []), ...enriquecido.titulo.split(/\s+/)].filter(Boolean);
          const vivas = await this.channelAttributes.candidatasFalabella(creds, palabras);
          categoriesPerMarketplace['falabella'] = [...(categoriesPerMarketplace['falabella'] ?? []), ...vivas].slice(0, 25);
        }
      }

      // Step 3: Build the categorization prompt with only the relevant top-5 categories (solo los canales que aún no tienen categoría)
      if (sinElegir.length) {
        const categorizationPrompt = this.buildCategorizationPrompt(
          dto.name,
          dto.description,
          sinElegir,
          categoriesPerMarketplace,
        );

        const catResponse = await this.openai.chat.completions.create({
          model: modeloDeepseek(),
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: 'You are an AI that STRICTLY outputs valid JSON arrays and objects only.' },
            { role: 'user', content: categorizationPrompt }
          ]
        });

        catJson = JSON.parse(catResponse.choices[0].message.content || '{}');
      }
      // Las categorías que el producto ya tenía se mantienen tal cual (y se marcan como elegidas para quien lea el resultado).
      for (const marketplace of dto.targetMarketplaces.map(m => m.toLowerCase())) {
        if (!elegidas[marketplace]) continue;
        catJson[`${marketplace}_category_id`] = elegidas[marketplace];
        categoryChecks[marketplace] = { id: elegidas[marketplace], confianza: 'elegida' };
      }

      // Falabella: la categoría se verifica con una segunda consulta; si ninguna encaja no se asigna ninguna
      // (publicar en la categoría equivocada es peor que pedir una revisión).
      if (sinElegir.map(m => m.toLowerCase()).includes('falabella')) {
        const creds = dto.userId ? await this.channelAttributes.credencialesDe(dto.userId).catch(() => null) : null;
        const r = await this.elegirCategoriaVerificada('falabella', enriquecido.name, enriquecido.description, categoriesPerMarketplace['falabella'] ?? [], {
          vision,
          excluir: [...(await this.bloqueadas?.idsDe(dto.storeId) ?? [])],
          preferida: catJson['falabella_category_id'] ? String(catJson['falabella_category_id']) : null,
          buscarMas: creds ? (palabras) => this.channelAttributes.candidatasFalabella(creds, palabras) : undefined,
        });
        categoryChecks['falabella'] = r;
        if (r.id) catJson['falabella_category_id'] = r.id;
        else delete catJson['falabella_category_id'];
      }

      // Ripley: igual que Falabella, la categoría elegida se verifica con una segunda consulta; si ninguna encaja no se asigna
      // ninguna (publicar en la categoría equivocada es peor que pedir una revisión).
      if (sinElegir.map(m => m.toLowerCase()).includes('ripley')) {
        const r = await this.elegirCategoriaVerificada('ripley', enriquecido.name, enriquecido.description, categoriesPerMarketplace['ripley'] ?? [], {
          vision,
          preferida: catJson['ripley_category_id'] ? String(catJson['ripley_category_id']) : null,
        });
        categoryChecks['ripley'] = r;
        if (r.id) catJson['ripley_category_id'] = r.id;
        else delete catJson['ripley_category_id'];
      }

      // Intercorp: igual que Falabella y Ripley. Candidatas por vectores, elección verificada con una segunda consulta y, si ninguna
      // encaja, una nueva búsqueda por vectores con las palabras que propone la IA (sus categorías están todas guardadas con vector).
      if (sinElegir.map(m => m.toLowerCase()).includes('intercorp')) {
        const r = await this.elegirCategoriaVerificada('intercorp', enriquecido.name, enriquecido.description, categoriesPerMarketplace['intercorp'] ?? [], {
          vision,
          preferida: catJson['intercorp_category_id'] ? String(catJson['intercorp_category_id']) : null,
          buscarMas: async (palabras) => {
            const texto = [...palabras, enriquecido.titulo].filter(Boolean).join(' ');
            if (!texto.trim()) return [];
            const mas = await this.vectorSearchService.findSimilarCategories(await this.categorySeederService.generateEmbedding(texto), 'intercorp', 12);
            // Las nuevas también sirven para leer sus atributos si se elige una de ellas.
            categoriesPerMarketplace['intercorp'] = [...(categoriesPerMarketplace['intercorp'] ?? []), ...mas];
            return mas;
          },
        });
        categoryChecks['intercorp'] = r;
        if (r.id) catJson['intercorp_category_id'] = r.id;
        else delete catJson['intercorp_category_id'];
      }

      // Step 4: Extract requiredAttributes from the matched category objects (already in memory)
      dto.targetMarketplaces.forEach(marketplace => {
        const electedId = catJson[`${marketplace.toLowerCase()}_category_id`];
        const topCats = categoriesPerMarketplace[marketplace.toLowerCase()] || [];
        const matched = topCats.find(c => c.categoryId === electedId);
        if (matched?.requiredAttributes) {
          categoryRequirements[marketplace.toLowerCase()] = matched.requiredAttributes;
        }
      });

      // Step 5: lo que cada canal REALMENTE pide. Mercado Libre tiene su propio clasificador
      // (las categorías guardadas aquí son de ejemplo y de otro país), y cada categoría
      // tiene sus atributos obligatorios con valores permitidos.
      for (const marketplace of dto.targetMarketplaces.map(m => m.toLowerCase())) {
        if (marketplace === 'mercadolibre' && !yaElegida('mercadolibre')) {
          const r = await this.elegirCategoriaMeli(enriquecido.name, enriquecido.description, enriquecido.titulo, vision);
          categoryChecks['mercadolibre'] = r;
          // Sin una que corresponda no se asigna ninguna: al publicar se vuelve a buscar y, si tampoco, la elige la persona.
          if (r.id) catJson['mercadolibre_category_id'] = r.id;
          else delete catJson['mercadolibre_category_id'];
        }
        const categoryId = catJson[`${marketplace}_category_id`];
        if (!categoryId) continue;
        // Cada categoría consultada queda guardada con sus atributos y las palabras que llevaron a ella.
        const reales = await this.channelAttributes.requisitos(marketplace, String(categoryId), dto.userId, {
          titulo: enriquecido.titulo,
          palabras: [vision?.productType ?? '', ...(vision?.keywords ?? [])].filter(Boolean),
        });
        if (reales) categoryRequirements[marketplace] = reales;

        // Ripley: sus atributos de color, tipo de producto, etc. son listas cerradas. La IA ve la lista completa si es corta o los
        // valores más parecidos al producto si es larga (la de tipos de producto tiene más de 2.000).
        if (marketplace === 'ripley' && categoryRequirements['ripley']?.length) {
          const listas = await this.channelAttributes.listasDeRipley(categoryRequirements['ripley'].map(a => a.listCode ?? ''));
          categoryRequirements['ripley'] = conOpcionesParaLaIa(
            categoryRequirements['ripley'], listas,
            [enriquecido.name, enriquecido.titulo, vision?.productType, ...(vision?.keywords ?? [])],
          );
        }

        // Intercorp: igual que Ripley. Sus listas cerradas (algunas, como «Tipo de producto», con miles de valores) van completas si
        // son cortas o con los valores más parecidos al producto si son largas; las listas salen de lo guardado de la categoría.
        if (marketplace === 'intercorp' && categoryRequirements['intercorp']?.length) {
          const listas = await this.channelAttributes.listasDeIntercorp(String(categoryId));
          categoryRequirements['intercorp'] = conOpcionesParaLaIa(
            categoryRequirements['intercorp'], listas,
            [enriquecido.name, enriquecido.titulo, vision?.productType, ...(vision?.keywords ?? [])],
          );
        }
      }

    } catch (error) {
      console.error('[AiService] Failed during Phase A Categorization:', error);
      categoryRequirements = {};
    }

    // 2. PHASE B: Construct and send the final prompt using the discovered requirements
    const generatorDto: GenerateListingsDto = {
      productName: dto.name,
      description: dto.description,
      targetMarketplaces: dto.targetMarketplaces,
      extractedAttributes: vision ? this.atributosDeVision(vision) : undefined,
      estimateMissing: dto.estimar,
      categoryRequirements
    };

    const generationPrompt = this.buildDynamicPrompt(generatorDto);

    try {
      const finalJson = await this.jsonDeLaIa(() => this.openai.chat.completions.create({
        model: modeloDeepseek(),
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'You are an AI that STRICTLY outputs valid JSON only.' },
          { role: 'user', content: generationPrompt }
        ]
      }));

      for (const [canal, requisitos] of Object.entries(categoryRequirements)) acortarALoPermitido(finalJson?.[canal]?.attributes, requisitos);

      // Ripley solo acepta EXACTAMENTE uno de los valores de sus listas: lo que escribió la IA se lleva a uno de ellos, y lo que no
      // tiene equivalente se quita para que quede como dato faltante (no se manda un valor que Ripley rechazaría).
      const atributosRipley = finalJson?.ripley?.attributes;
      if (atributosRipley && categoryRequirements['ripley']?.length) {
        const listas = await this.channelAttributes.listasDeRipley(categoryRequirements['ripley'].map(a => a.listCode ?? ''));
        const ajuste = ajustarAtributosDeRipley(atributosRipley, categoryRequirements['ripley'], listas);
        finalJson.ripley.attributes = ajuste.atributos;
        if (Object.keys(ajuste.ajustados).length) console.log('[AiService] Ripley: valores llevados a su lista:', JSON.stringify(ajuste.ajustados));
        if (ajuste.invalidos.length) console.warn('[AiService] Ripley: sin equivalente en su lista, quedan como faltantes:', ajuste.invalidos.join(', '));
      }

      // Intercorp: lo mismo, contra la lista COMPLETA de cada atributo (no solo los candidatos que vio la IA).
      const atributosIntercorp = finalJson?.intercorp?.attributes;
      const categoriaIntercorp = catJson['intercorp_category_id'];
      if (atributosIntercorp && categoriaIntercorp && categoryRequirements['intercorp']?.length) {
        const listas = await this.channelAttributes.listasDeIntercorp(String(categoriaIntercorp));
        const ajuste = ajustarAtributosDeRipley(atributosIntercorp, categoryRequirements['intercorp'], listas);
        finalJson.intercorp.attributes = ajuste.atributos;
        if (ajuste.invalidos.length) console.warn('[AiService] Intercorp: sin equivalente en su lista, quedan como faltantes:', ajuste.invalidos.join(', '));
      }

      // Lo que la IA estimó (solo en modo masivo) se anota aparte y se quita de los atributos.
      const estimatedAttributes: Record<string, string[]> = {};
      for (const [marketplace, listing] of Object.entries<any>(finalJson ?? {})) {
        const lista = listing?.attributes?._estimated;
        if (listing?.attributes && '_estimated' in listing.attributes) {
          delete listing.attributes._estimated;
          if (Array.isArray(lista) && lista.length) estimatedAttributes[marketplace] = lista.map(String);
        }
      }

      // Descripción HTML estándar de la agencia para los canales que aceptan HTML.
      const aceptaHtml = !!dto.incluirHtml || dto.targetMarketplaces.map(m => m.toLowerCase()).some(m => ['falabella', 'shopify', 'woocommerce', 'ripley', 'intercorp'].includes(m));
      const atributosParaFicha: Record<string, any> = { ...(vision ? this.atributosDeVision(vision) : {}) };
      for (const listing of Object.values<any>(finalJson ?? {})) Object.assign(atributosParaFicha, listing?.attributes ?? {});
      // Si el producto ya tiene su ficha HTML general se reutiliza tal cual: es información general, la misma en todos los canales.
      const ficha = dto.htmlExistente?.trim()
        ? { html: dto.htmlExistente }
        : aceptaHtml
        ? await this.generarDescripcionHtml({
            nombre: enriquecido.name,
            textoCliente: textoDelCliente,
            vision,
            atributos: atributosParaFicha,
            imagenesDelProducto: dto.imageUrls ?? [],
            urlsDelCliente,
            ejes: dto.ejes,
          })
        : null;
      const htmlDescription = ficha?.html ?? null;
      // Ripley usa la misma ficha HTML estándar: queda guardada como su descripción (igual que al prepararlo), no el texto corto de la IA.
      if (htmlDescription && finalJson?.ripley) finalJson.ripley.description = htmlDescription;
      // Intercorp acepta HTML: su descripción es la misma ficha HTML general.
      if (htmlDescription && finalJson?.intercorp) finalJson.intercorp.description = htmlDescription;

      // Falabella calcula el envío con las medidas del paquete: se estiman si el cliente no las dio.
      // Se estiman siempre: Ripley y Mercado Libre también las usan, y quien edita las revisa marcadas como estimadas.
      const packageEstimate = await this.estimarPaquete(textoDelCliente, enriquecido.name, vision);

      // Las medidas obligatorias de la categoría de Mercado Libre que la IA dejó vacías (p. ej. la profundidad) salen de las del paquete.
      const requisitosMeli = categoryRequirements['mercadolibre'] ?? [];
      const atributosMeli = finalJson?.mercadolibre?.attributes;
      if (atributosMeli && requisitosMeli.some((r: any) => r.isRequired && !String(atributosMeli[r.name] ?? '').trim())) {
        const paquete = packageEstimate ?? await this.estimarPaquete(textoDelCliente, enriquecido.name, vision);
        const medidas = medidasQueFaltan(atributosMeli, requisitosMeli, paquete);
        if (Object.keys(medidas).length) {
          Object.assign(atributosMeli, medidas);
          estimatedAttributes['mercadolibre'] = [...new Set([...(estimatedAttributes['mercadolibre'] ?? []), ...Object.keys(medidas)])];
        }
      }

      // Bundle the results from Phase A (Categorization) and Phase B (Generation) together
      return {
        categorizedAs: catJson,
        categoryChecks,
        generatedListings: finalJson,
        vision,
        packageEstimate,
        estimatedAttributes,
        htmlDescription,
        // Lo obligatorio que la IA no pudo deducir: es lo único que el cliente tiene que completar.
        missingAttributes: this.atributosFaltantes(finalJson, categoryRequirements),
      };

    } catch (error) {
      console.error('[AiService] Failed during Phase B Generation:', error);
      throw new InternalServerErrorException('Failed to generate product content via AI.');
    }
  }

  /** La IA a veces devuelve un JSON con comillas sin escapar: se pide de nuevo antes de dar el producto por fallido. */
  async jsonDeLaIa(pedir: () => Promise<any>, intentos = 3): Promise<any> {
    for (let i = 1; ; i++) {
      const respuesta = await pedir();
      try {
        return JSON.parse(respuesta.choices[0].message.content || '{}');
      } catch (error) {
        if (i >= intentos) throw error;
        console.warn(`[AiService] La IA devolvió un JSON inválido (intento ${i} de ${intentos}); se vuelve a pedir.`);
      }
    }
  }

  /** El nombre y la descripción que usa la IA: lo del cliente, completado con lo que se ve en las fotos. */
  private combinarConVision(name: string, description: string, vision: ProductVision | null) {
    const nombreCliente = (name ?? '').trim();
    const descCliente = (description ?? '').trim();
    if (!vision) return { name: nombreCliente, description: descCliente, titulo: nombreCliente };
    // Si el cliente solo escribió algo corto o repitió el mismo texto, el nombre de la foto es mejor base.
    const nombreVago = nombreCliente.length < 12;
    const nombre = nombreVago ? [vision.suggestedName, nombreCliente].filter(Boolean).join(' ') : nombreCliente;
    const descripcion = [descCliente, vision.description].filter((t, i, a) => t && a.indexOf(t) === i).join(' ');
    return { name: nombre, description: descripcion || nombre, titulo: nombreVago ? vision.suggestedName : nombreCliente };
  }

  /**
   * Medidas del paquete ya embalado (cm) y peso (kg). Si el cliente las dio en su texto se respetan
   * tal cual; si no, se estiman con lo que se sabe del producto. Devuelve null si no se pudo.
   */
  public async estimarPaquete(textoDelCliente: string, nombre: string, vision: ProductVision | null, opcion?: string) {
    try {
      const respuesta = await this.openai.chat.completions.create({
        model: modeloDeepseek(),
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'You are an AI that STRICTLY outputs valid JSON only.' },
          {
            role: 'user',
            content: `Eres un experto en logística de e-commerce. Estima las dimensiones del PAQUETE ya embalado y listo para enviar de este producto.

Producto: ${nombre}${opcion ? `\nMedida o variante concreta de este paquete: ${opcion} (estima SOLO el paquete de esa; si el texto dice qué incluye, úsalo)` : ''}
Tipo: ${vision?.productType ?? 'no indicado'} · Material: ${vision?.material ?? 'no indicado'}
Texto escrito por el cliente: "${textoDelCliente || '(nada)'}"

Reglas:
- Si el texto del cliente indica medidas o peso, úsalos EXACTOS (conviértelos a cm y kg).
- Lo que no indique, estímalo con valores típicos de ese tipo de producto ya empacado.
- Devuelve "fromClient": true SOLO si el cliente dio las cuatro cosas (ancho, largo, alto y peso).
- Valores positivos; ancho <= largo.

Responde únicamente: { "packageWidth": cm, "packageLength": cm, "packageHeight": cm, "packageWeight": kg, "fromClient": boolean }`,
          },
        ],
      });
      return normalizarPaquete(JSON.parse(respuesta.choices[0]?.message?.content || '{}'));
    } catch (error) {
      console.warn('[AiService] No se pudieron estimar las medidas del paquete:', error);
      return null;
    }
  }

  /**
   * Redacta la ficha HTML con el estándar de la agencia. La IA solo escribe los textos (en un JSON);
   * la estructura, los estilos y las imágenes los pone el código, así que la plantilla nunca cambia.
   * Imágenes: las que el cliente pasó (GIFs) y, si faltan, las fotos del producto.
   */
  public async generarDescripcionHtml(datos: {
    nombre: string; textoCliente: string; vision?: ProductVision | null; atributos?: Record<string, any>;
    imagenesDelProducto: string[]; urlsDelCliente: string[]; ejes?: EjeParaIA[];
  }): Promise<{ html: string; title: string; texto: string } | null> {
    // Un fallo pasajero de la IA (límite de llamadas, respuesta mal formada) no debe dejar la ficha sin HTML: se intenta una segunda vez.
    for (let intento = 1; intento <= 2; intento++) {
      const ficha = await this.generarDescripcionHtmlUnaVez(datos);
      if (ficha) return ficha;
      if (intento < 2) await new Promise((r) => setTimeout(r, 1500));
    }
    return null;
  }

  private async generarDescripcionHtmlUnaVez(datos: {
    nombre: string; textoCliente: string; vision?: ProductVision | null; atributos?: Record<string, any>;
    imagenesDelProducto: string[]; urlsDelCliente: string[]; ejes?: EjeParaIA[];
  }): Promise<{ html: string; title: string; texto: string } | null> {
    try {
      const conOpciones = !!datos.ejes?.some((e) => e.values?.length);
      const opcionesDelPrompt = conOpciones ? ',\n  "options": [ { "value": "valor exacto de una opción", "includes": "qué incluye o trae esa opción, SOLO si el cliente lo dijo" } ]' : '';
      const reglaDeOpciones = conOpciones ? '\n"options": una entrada por cada valor de las opciones disponibles que tenga detalle en la información del cliente (por ejemplo qué piezas trae cada medida). Copia el detalle fiel, sin inventar; si de un valor no hay detalle, no lo pongas.' : '';
      const respuesta = await this.openai.chat.completions.create({
        model: modeloDeepseek(),
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'You are an AI that STRICTLY outputs valid JSON only.' },
          {
            role: 'user',
            content: `Actúa como un Copywriter Senior y Experto en SEO para E-commerce, especializado en optimizar catálogos para Falabella y otros marketplaces de alto rendimiento.
Transforma la información del producto en una ficha de ventas persuasiva. Solo redactas los textos; el diseño ya está resuelto.

Reglas:
- SEO: títulos y descripciones con palabras clave relevantes de forma natural. Que el cliente entienda rápido el valor del producto.
- COPYWRITING: convierte las características técnicas en beneficios claros.
- No inventes datos técnicos (medidas, materiales, certificaciones, garantías): usa solo lo que está en la información dada. Si falta un dato, no lo incluyas en "specs".
- Sin precios, datos de contacto ni menciones a otras tiendas.
- Español neutro, sin mayúsculas sostenidas ni signos de exclamación en exceso.
- INTRODUCCIÓN CORTA Y PRECISA: "intro1" e "intro2" son frases breves y concretas, sin relleno ni rodeos ni promesas genéricas («tu cuerpo necesita…», «lleva tus metas al siguiente nivel»). Los detalles van en los beneficios y las especificaciones, no en la introducción: el texto inicial no debe tapar las imágenes de la ficha.

Producto: ${datos.nombre}
Información del cliente: ${datos.textoCliente || '(ninguna)'}
Tipo de producto: ${datos.vision?.productType ?? 'no indicado'}
Datos conocidos: ${JSON.stringify(datos.atributos ?? {})}

Responde únicamente este JSON:
{
  "title": "título del producto optimizado para SEO, entre 40 y 100 caracteres",
  "intro1": "UNA sola frase de máximo 20 palabras: qué es el producto y su beneficio principal",
  "intro2": "UNA sola frase de máximo 20 palabras con un dato concreto (uso, sabor, medida o compatibilidad); si no aporta nada nuevo, déjalo vacío",
  "benefits": [ { "subtitle": "beneficio", "text": "descripción corta e impactante", "alt": "texto alternativo SEO de la imagen" } ],
  "why": [ { "feature": "característica", "benefit": "beneficio que aporta" } ],
  "specs": [ { "label": "dato técnico", "value": "valor" } ]${opcionesDelPrompt}
}
"benefits" debe tener exactamente 4 elementos, "why" hasta 6 y "specs" hasta 8.${reglaDeOpciones}`,
          },
        ],
      });
      const contenido = normalizarContenido(JSON.parse(respuesta.choices[0]?.message?.content || '{}'), datos.nombre, datos.ejes);
      if (!contenido) return null;
      return { html: renderDescripcionHtml(contenido, elegirImagenes(datos.urlsDelCliente, datos.imagenesDelProducto)), title: contenido.title, texto: textoPlanoDeContenido(contenido) };
    } catch (error) {
      console.warn('[AiService] No se pudo generar la descripción HTML:', error);
      return null;
    }
  }

  /**
   * Para los valores de variante que un canal no tiene en su lista cerrada (un color, una talla, un tamaño): a qué opción VÁLIDA corresponde cada uno.
   * Primero por texto (nombre del producto, valor y lista); lo que el texto no resuelve, y los valores que caerían en la misma opción,
   * se resuelve mirando la foto de la variante. Solo sugiere: nunca inventa una opción fuera de la lista ni cambia nada.
   */
  public async sugerirOpcionesDeLista(entrada: {
    canal: string; producto: string; dato: string; opciones: string[];
    valores: { valor: string; imagen?: string | null; enConflicto?: boolean }[];
  }): Promise<{ valor: string; opcion: string | null; motivo: string; origen: 'ia' | 'foto' | null }[]> {
    const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ]+/g, ' ').trim();
    const enLista = (v: unknown) => (typeof v === 'string' ? entrada.opciones.find((o) => norm(o) === norm(v)) ?? null : null);
    const salida = new Map<string, { valor: string; opcion: string | null; motivo: string; origen: 'ia' | 'foto' | null }>();
    for (const v of entrada.valores) salida.set(v.valor, { valor: v.valor, opcion: null, motivo: '', origen: null });
    if (!entrada.valores.length || !entrada.opciones.length) return [...salida.values()];

    // 1) Por texto: una sola consulta con todos los valores.
    try {
      const respuesta = await this.openai.chat.completions.create({
        model: modeloDeepseek(),
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'You are an AI that STRICTLY outputs valid JSON only.' },
          {
            role: 'user',
            content: `Eres un experto en catálogos de e-commerce. En ${entrada.canal} el dato «${entrada.dato}» solo admite las opciones de esta lista cerrada:
${JSON.stringify(entrada.opciones)}

Producto: ${entrada.producto}
Valores que escribió la persona y que no están en la lista: ${JSON.stringify(entrada.valores.map((v) => v.valor))}

Para cada valor elige la opción de la lista que mejor lo represente (por ejemplo un tono específico → su color básico más cercano). El valor puede ser un estampado o un nombre comercial («Leopardo», «Vaca», «Nude»): úsalo con lo que sabes del producto y elige el color de la lista más parecido.
Reglas estrictas:
- Solo puedes elegir entre las opciones de esa lista. La opción debe ser EXACTAMENTE una de ellas, escrita igual; nunca inventes ni adaptes una.
- Si ninguna lo representa razonablemente, devuelve null.
- "motivo": una frase corta en español.
Responde únicamente: { "resultados": [ { "valor": "…", "opcion": "…" o null, "motivo": "…" } ] }`,
          },
        ],
      });
      const crudo = JSON.parse(respuesta.choices[0]?.message?.content || '{}');
      for (const r of Array.isArray(crudo?.resultados) ? crudo.resultados : []) {
        const fila = entrada.valores.find((v) => norm(v.valor) === norm(String(r?.valor ?? '')));
        const opcion = enLista(r?.opcion);
        if (fila && opcion) salida.set(fila.valor, { valor: fila.valor, opcion, motivo: String(r?.motivo ?? '').slice(0, 160), origen: 'ia' });
      }
    } catch (error: any) {
      console.warn('[AiService] No se pudieron sugerir opciones por texto:', error?.message);
    }

    // 2) Por foto: lo que el texto no resolvió y los valores que caerían en la misma opción que otro.
    const porFoto = entrada.valores.filter((v) => v.imagen && (!salida.get(v.valor)?.opcion || v.enConflicto));
    if (porFoto.length) {
      const vistas = await this.vision.elegirOpcionesPorFoto({
        producto: entrada.producto, dato: entrada.dato, opciones: entrada.opciones,
        items: porFoto.map((v) => ({ valor: v.valor, imagen: v.imagen as string })),
      });
      for (const r of vistas) {
        if (r.opcion) salida.set(r.valor, { valor: r.valor, opcion: r.opcion, motivo: r.motivo, origen: 'foto' });
      }
    }
    return [...salida.values()];
  }

  /** Elige, entre candidatas, la categoría de un marketplace que mejor le va a un producto. */
  public async elegirCategoria(marketplace: string, nombre: string, descripcion: string, candidatas: MarketplaceCategory[]): Promise<string | null> {
    if (!candidatas.length) return null;
    try {
      const prompt = this.buildCategorizationPrompt(nombre, descripcion, [marketplace], { [marketplace.toLowerCase()]: candidatas });
      const r = await this.openai.chat.completions.create({
        model: modeloDeepseek(),
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'You are an AI that STRICTLY outputs valid JSON arrays and objects only.' },
          { role: 'user', content: prompt },
        ],
      });
      const id = JSON.parse(r.choices[0]?.message?.content || '{}')[`${marketplace.toLowerCase()}_category_id`];
      return id && candidatas.some(c => c.categoryId === String(id)) ? String(id) : null;
    } catch (error) {
      console.warn('[AiService] No se pudo elegir la categoría:', error);
      return null;
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Categoría: elegir, verificar y detectar las dudosas
  // ─────────────────────────────────────────────────────────────

  private static readonly CONECTORES = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'y', 'e', 'o', 'u', 'para', 'con', 'sin', 'en', 'por', 'un', 'una', 'a', 'al', 'and', 'the', 'of', 'for', 'with']);

  /** Palabras con significado de un texto: sin tildes, sin conectores y sin plurales simples. */
  private palabrasClave(texto: string): Set<string> {
    const limpio = String(texto ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9ñ\s]/g, ' ');
    const palabras = limpio.split(/\s+/).filter(p => p.length > 2 && !AiService.CONECTORES.has(p));
    return new Set(palabras.map(p => (p.length > 4 ? p.replace(/(es|s)$/, '') : p)));
  }

  /** ¿La ruta de la categoría comparte alguna palabra con el producto? Sin ninguna, la elección es sospechosa. */
  public coincidenciaDeCategoria(ruta: string, textos: (string | undefined | null)[]): boolean {
    const deLaRuta = this.palabrasClave(ruta);
    const delProducto = this.palabrasClave(textos.filter(Boolean).join(' '));
    for (const p of deLaRuta) {
      if (delProducto.has(p)) return true;
      for (const q of delProducto) if (p.length > 4 && q.length > 4 && (p.startsWith(q.slice(0, 5)) || q.startsWith(p.slice(0, 5)))) return true;
    }
    return false;
  }

  private async jsonDeIa(prompt: string): Promise<any | null> {
    try {
      const r = await this.openai.chat.completions.create({
        model: modeloDeepseek(),
        response_format: { type: 'json_object' },
        temperature: 0,
        messages: [
          { role: 'system', content: 'You are an AI that STRICTLY outputs valid JSON only.' },
          { role: 'user', content: prompt },
        ],
      });
      return JSON.parse(r.choices[0]?.message?.content || '{}');
    } catch (error: any) {
      console.warn('[AiService] Consulta de categoría no disponible:', error?.message);
      return null;
    }
  }

  private descripcionParaCategoria(nombre: string, descripcion: string, vision?: ProductVision | null): string {
    return [
      `Nombre: ${nombre}`,
      descripcion ? `Descripción: ${String(descripcion).slice(0, 500)}` : '',
      vision?.productType ? `Tipo de producto visto en las fotos: ${vision.productType}` : '',
      vision?.keywords?.length ? `Palabras clave: ${vision.keywords.slice(0, 8).join(', ')}` : '',
    ].filter(Boolean).join('\n');
  }

  /**
   * Segunda opinión sobre una categoría: ¿un comprador esperaría encontrar este producto ahí?
   * Si la consulta falla no se bloquea (ok con `incierta`), pero la confianza bajará.
   */
  public async verificarCategoria(
    nombre: string,
    descripcion: string,
    vision: ProductVision | null | undefined,
    ruta: string,
  ): Promise<{ ok: boolean; motivo: string; incierta?: boolean }> {
    const r = await this.jsonDeIa(`Eres un revisor estricto de catálogo de un marketplace.
Producto:
${this.descripcionParaCategoria(nombre, descripcion, vision)}

Categoría propuesta: ${ruta}

Razona en tres pasos antes de decidir:
1. ¿Qué ES exactamente el producto (tipo de artículo y para qué sirve)?
2. ¿Qué tipo de artículos se venden en la última categoría de la ruta propuesta?
3. ¿Son el MISMO tipo de artículo? No basta con que ambos sean de cocina, del hogar o eléctricos: debe ser el mismo tipo de artículo
   (una máquina para hacer donas NO va en secaplatos, ni en compactadores de basura, ni en vajilla).
Responde solo JSON: {"producto_es": "...", "categoria_vende": "...", "ok": true|false, "motivo": "una frase corta"}`);
    if (!r || typeof r.ok !== 'boolean') return { ok: true, motivo: 'no se pudo verificar', incierta: true };
    return { ok: r.ok, motivo: String(r.motivo ?? '').slice(0, 200) };
  }

  /**
   * Productos de una misma carga: cuáles son el mismo tipo de artículo que los de una categoría de referencia y deberían estar en ella.
   * Solo propone categorías de la lista; quien llama las verifica antes de aplicarlas. El SKU no se envía.
   */
  public async igualarCategorias(
    productos: { nombre: string; tipo?: string | null; categoria: string | null }[],
    referencias: { id: string; ruta: string }[],
  ): Promise<{ indice: number; categoriaId: string }[]> {
    const lista = productos.map((p, i) => `P${i + 1}. ${p.nombre}${p.tipo ? ` (tipo: ${p.tipo})` : ''} -> categoría actual: ${p.categoria ?? 'ninguna'}`).join('\n');
    const r = await this.jsonDeIa(`Eres un revisor de catálogo. Estos productos se cargaron juntos y los del mismo tipo de artículo deben quedar en la misma categoría.

Productos:
${lista}

Categorías de referencia (ya usadas por varios de ellos):
${referencias.map(c => `ID: "${c.id}" -> ${c.ruta}`).join('\n')}

Indica SOLO los productos sin categoría, o con una distinta, que son el MISMO tipo de artículo que los de una categoría de referencia.
No cambies un producto que es otro tipo de artículo, aunque comparta tema o temporada (un bolso de playa es un bolso; una salida de playa es ropa).
Ante la duda, no lo incluyas.
Responde solo JSON: {"cambios": [{"producto": "P1", "category_id": "<ID de referencia>"}]}`);
    return (Array.isArray(r?.cambios) ? r.cambios : [])
      .map((c: any) => ({ indice: Number(String(c?.producto ?? '').replace(/^P/i, '')) - 1, categoriaId: String(c?.category_id ?? '') }))
      .filter((c: { indice: number; categoriaId: string }) => Number.isInteger(c.indice) && !!productos[c.indice] && referencias.some(x => x.id === c.categoriaId));
  }

  private async pedirCategoria(
    nombre: string,
    descripcion: string,
    vision: ProductVision | null | undefined,
    candidatas: MarketplaceCategory[],
  ): Promise<{ id: string | null; confianza: number; palabras: string[] }> {
    const lista = candidatas.map(c => `ID: "${c.categoryId}" -> ${c.name}`).join('\n');
    const r = await this.jsonDeIa(`Eres un experto clasificador de catálogo e-commerce.
Producto:
${this.descripcionParaCategoria(nombre, descripcion, vision)}

Categorías candidatas:
${lista}

Elige la categoría MÁS ESPECÍFICA donde este producto concreto se vendería. Si NINGUNA encaja de verdad, devuelve null:
es preferible no elegir a elegir una categoría de otro tipo de producto.
Responde solo JSON: {"category_id": "<ID de la lista o null>", "confidence": <número entre 0 y 1>,
"search_words": ["3 a 5 palabras en español que usarías para buscar la categoría correcta en el árbol del marketplace"]}`);
    const id = r?.category_id != null ? String(r.category_id) : null;
    return {
      id: id && candidatas.some(c => c.categoryId === id) ? id : null,
      confianza: Math.max(0, Math.min(1, Number(r?.confidence ?? 0.5))),
      palabras: Array.isArray(r?.search_words) ? r.search_words.map(String).slice(0, 5) : [],
    };
  }

  /**
   * Elige la categoría y la verifica con una segunda consulta. Si la verificación la rechaza, esa categoría se descarta y se
   * prueba otra; si ninguna candidata encaja, busca con otras palabras en el árbol del canal. Devuelve id nulo si nada convence:
   * es mejor no publicar que publicar en la categoría equivocada.
   */
  public async elegirCategoriaVerificada(
    marketplace: string,
    nombre: string,
    descripcion: string,
    candidatas: MarketplaceCategory[],
    opciones: {
      vision?: ProductVision | null;
      /** Categorías que ya se sabe que no sirven para este producto. */
      excluir?: string[];
      /** Una elección previa que solo hay que verificar. */
      preferida?: string | null;
      /** Búsqueda ampliada en el árbol del canal, con palabras nuevas. */
      buscarMas?: (palabras: string[]) => Promise<MarketplaceCategory[]>;
    } = {},
  ): Promise<{ id: string | null; confianza: 'alta' | 'baja' | 'ninguna'; motivo?: string; ruta?: string }> {
    const excluidas = new Set((opciones.excluir ?? []).map(String));
    const unicas = new Map<string, MarketplaceCategory>();
    for (const c of candidatas ?? []) if (c?.categoryId && !excluidas.has(String(c.categoryId))) unicas.set(String(c.categoryId), c);
    let pool = [...unicas.values()];
    let preferida = opciones.preferida && unicas.has(String(opciones.preferida)) ? String(opciones.preferida) : null;
    let ampliado = false;
    let ultimoMotivo = '';
    const textos = [nombre, descripcion.slice(0, 200), opciones.vision?.productType, ...(opciones.vision?.keywords ?? [])];

    for (let ronda = 0; ronda < 5; ronda++) {
      let elegida: MarketplaceCategory | undefined;
      let confianza = 0.8;
      let alternativas: string[] = [];
      if (preferida) {
        elegida = pool.find(c => String(c.categoryId) === preferida);
        preferida = null;
      } else if (pool.length) {
        const r = await this.pedirCategoria(nombre, descripcion, opciones.vision, pool);
        elegida = r.id ? pool.find(c => String(c.categoryId) === r.id) : undefined;
        confianza = r.confianza;
        alternativas = r.palabras;
      }

      if (!elegida) {
        if (!ampliado && opciones.buscarMas) {
          ampliado = true;
          const palabras = [...alternativas, opciones.vision?.productType ?? '', ...(opciones.vision?.keywords ?? []).slice(0, 4)].filter(Boolean);
          const mas = (await opciones.buscarMas(palabras).catch(() => [] as MarketplaceCategory[]))
            .filter(c => c?.categoryId && !excluidas.has(String(c.categoryId)) && !pool.some(p => String(p.categoryId) === String(c.categoryId)));
          if (mas.length) {
            pool = [...pool, ...mas];
            continue;
          }
        }
        return { id: null, confianza: 'ninguna', motivo: ultimoMotivo || 'ninguna categoría candidata encaja con el producto' };
      }

      const veredicto = await this.verificarCategoria(nombre, descripcion, opciones.vision, elegida.name);
      if (veredicto.ok) {
        const coincide = this.coincidenciaDeCategoria(elegida.name, textos);
        const alta = confianza >= 0.7 && coincide && !veredicto.incierta;
        return {
          id: String(elegida.categoryId),
          confianza: alta ? 'alta' : 'baja',
          ruta: elegida.name,
          ...(alta ? {} : { motivo: veredicto.incierta ? 'no se pudo verificar la categoría' : !coincide ? 'la categoría no comparte palabras con el producto: revisa que sea la correcta' : 'la IA no está segura de esta categoría' }),
        };
      }
      excluidas.add(String(elegida.categoryId));
      pool = pool.filter(c => String(c.categoryId) !== String(elegida!.categoryId));
      ultimoMotivo = veredicto.motivo || `«${elegida.name}» no corresponde al producto`;
    }
    return { id: null, confianza: 'ninguna', motivo: ultimoMotivo || 'ninguna categoría candidata encaja con el producto' };
  }

  /** Categoría de Mercado Libre: las que propone su predictor, y solo la que de verdad corresponde al producto. */
  public async elegirCategoriaMeli(nombre: string, descripcion: string, titulo: string, vision?: ProductVision | null) {
    const frases = [titulo, vision?.productType ?? '', (vision?.keywords ?? []).slice(0, 3).join(' '), nombre];
    const candidatas = await this.channelAttributes.candidatasMeli(frases);
    return this.elegirCategoriaVerificada('mercadolibre', nombre || titulo, descripcion ?? '', candidatas, {
      vision,
      preferida: candidatas[0]?.categoryId ?? null,
    });
  }

  /**
   * Completa de una vez los datos obligatorios de una categoría. Devuelve los valores y cuáles son estimados
   * (los que no se podían deducir y se eligió el más probable).
   */
  /**
   * Propone en qué se diferencian las fichas de una familia de variantes (color, talla, plazas…) y el valor de cada SKU,
   * leyendo títulos y atributos (el SKU no se le manda). Solo lo que esté escrito: si no hay certeza devuelve confianza «baja». El llamador
   * comprueba cada valor contra los datos de la ficha antes de usarlo.
   */
  public async proponerEjesDeVariacion(fichas: { sellerSku: string; nombre: string; variation: string | null; atributos: Record<string, string> }[]) {
    if (fichas.length < 2) return null;
    try {
      const enviadas = fichas.slice(0, 60);
      const lista = enviadas.map((f, i) => fichaSinSku(f, `F${i + 1}`)).join('\n');
      const r = await this.openai.chat.completions.create({
        model: modeloDeepseek(),
        response_format: { type: 'json_object' },
        temperature: 0,
        messages: [
          { role: 'system', content: 'You are an AI that STRICTLY outputs valid JSON only.' },
          {
            role: 'user',
            content: `Estas fichas de un marketplace son variantes de un mismo producto. Indica en qué se diferencian (los ejes de variación: Color, Talla, Plazas, Tamaño, Modelo…) y el valor de cada ficha (F1, F2…).

${lista}

Reglas estrictas:
- Usa SOLO lo que está escrito en el título, la variación o los atributos. No inventes.
- El valor de cada ficha debe aparecer escrito en ELLA (título, variación o atributo). Escribe los valores como palabras normales («Azul acero», «Beige claro»), no como códigos pegados. Si un código no se puede traducir con certeza (por ejemplo «PP» o «TU»), NO lo traduzcas ni lo adivines: devuelve confianza "baja".
- Los atributos que empiezan por «pagina_» son lo que muestra la página pública del marketplace para ESA ficha (talla, color…): son la mejor evidencia.
- Un título que lista varios colores ("BLANCO / NEGRO / BEIGE") es el mismo para todas: no sirve por sí solo para asignar un color a una ficha.
- Entre 1 y 3 ejes. Todas las fichas deben tener valor en todos los ejes y las combinaciones no pueden repetirse.
- Si no hay certeza: confianza "baja" y explica por qué en "motivo".
Responde solo un JSON: { "ejes": [{ "nombre": "Color", "evidencia": "de dónde sale" }], "valores": { "<F1, F2…>": { "<nombre del eje>": "valor" } }, "confianza": "alta" | "media" | "baja", "motivo": "…" }`,
          },
        ],
      });
      const j = JSON.parse(r.choices[0]?.message?.content || '{}');
      const confianza = ['alta', 'media', 'baja'].includes(j.confianza) ? j.confianza : 'baja';
      return {
        ejes: Array.isArray(j.ejes) ? j.ejes.map((e: any) => ({ nombre: String(e?.nombre ?? ''), evidencia: e?.evidencia ? String(e.evidencia) : undefined })) : [],
        valores: porSku(j.valores && typeof j.valores === 'object' ? (j.valores as Record<string, Record<string, string>>) : {}, enviadas),
        confianza: confianza as 'alta' | 'media' | 'baja',
        motivo: j.motivo ? String(j.motivo) : undefined,
      };
    } catch (error: any) {
      console.warn(`[AI] No se pudieron proponer los ejes de variación: ${error?.message}`);
      return null;
    }
  }

  /**
   * Un canal no acepta un eje con el nombre que tiene («Talla») y ofrece otros datos de variante («Color», «Tamaño cama»). Elige a cuál de
   * esos datos corresponde el eje mirando SUS VALORES («2 plazas», «King» son tamaños de cama). Devuelve el nombre exacto de una de las
   * opciones, o null si no hay certeza: nunca inventa un nombre fuera de la lista.
   */
  public async sugerirRenombreDeEje(entrada: { producto: string; eje: string; valores: string[]; opciones: string[] }): Promise<string | null> {
    const opciones = [...new Set(entrada.opciones.map((o) => String(o ?? '').trim()).filter(Boolean))];
    if (!opciones.length || !entrada.valores.length) return null;
    try {
      const r = await this.openai.chat.completions.create({
        model: modeloDeepseek(),
        response_format: { type: 'json_object' },
        temperature: 0,
        messages: [
          { role: 'system', content: 'You are an AI that STRICTLY outputs valid JSON only.' },
          {
            role: 'user',
            content: `Un producto de e-commerce tiene una variación llamada «${entrada.eje}» con estos valores: ${entrada.valores.slice(0, 12).map((v) => `«${v}»`).join(', ')}.
Producto: ${entrada.producto.slice(0, 200)}.
El marketplace no acepta el nombre «${entrada.eje}» y ofrece estos datos de variante: ${opciones.map((o) => `«${o}»`).join(', ')}.
Elige a CUÁL de ellos corresponde la variación, según lo que significan los VALORES (no el nombre). Si ninguno corresponde con certeza, devuelve null. No inventes un nombre fuera de la lista.
Responde solo un JSON: { "opcion": "<uno de la lista o null>", "motivo": "…" }`,
          },
        ],
      });
      const j = JSON.parse(r.choices[0]?.message?.content || '{}');
      const elegida = String(j.opcion ?? '').trim().toLowerCase();
      return opciones.find((o) => o.toLowerCase() === elegida) ?? null;
    } catch (error: any) {
      console.warn(`[AI] No se pudo sugerir el nombre del eje: ${error?.message}`);
      return null;
    }
  }

  /**
   * Frases cortas, de lo que ES el producto (sin marca ni color), con las que buscar su categoría en Mercado Libre cuando
   * el título solo no la encuentra: «desmenuzador de pollo» → «utensilio para desmenuzar carne», «pinzas de cocina»…
   */
  public async consultasDeCategoria(nombre: string, descripcion: string): Promise<string[]> {
    try {
      const r = await this.openai.chat.completions.create({
        model: modeloDeepseek(),
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'You are an AI that STRICTLY outputs valid JSON only.' },
          {
            role: 'user',
            content: `Necesito encontrar la categoría de Mercado Libre Perú de este producto, pero el buscador no la halla con su título.
Producto: ${nombre}
Descripción: ${String(descripcion ?? '').slice(0, 600)}

Da de 4 a 6 frases de búsqueda en español, de 2 a 5 palabras, de lo que ES el producto: su tipo genérico y sinónimos o el grupo al que pertenece
(de lo más específico a lo más general). Sin marcas, colores ni medidas.
Responde solo un JSON: { "consultas": ["...", "..."] }`,
          },
        ],
      });
      const j = JSON.parse(r.choices[0]?.message?.content || '{}');
      return (Array.isArray(j.consultas) ? j.consultas : []).map((c: any) => String(c).trim()).filter(Boolean).slice(0, 6);
    } catch (error: any) {
      console.warn(`[AI] No se pudieron proponer consultas de categoría: ${error?.message}`);
      return [];
    }
  }

  public async completarAtributos(
    nombre: string,
    descripcion: string,
    atributos: CategoryAttribute[],
    conocidos: Record<string, any> = {},
    /** Todo lo que se sabe del producto: lo que escribió el cliente, lo que se ve en las fotos y las medidas. El SKU es de manejo interno y nunca va a la IA. */
    contexto: { textoCliente?: string; vision?: any; medidas?: string } = {},
  ) {
    // Los obligatorios se estiman si hace falta; los opcionales solo se llenan si el producto lo dice o se ve (suben la calidad de la ficha).
    if (!atributos.length) return { values: {} as Record<string, string>, estimated: [] as string[], error: undefined as string | undefined };
    try {
      const lista = atributos.map(a => `- "${a.name}" (${a.isRequired ? 'OBLIGATORIO' : 'opcional'}): ${a.description}${a.options?.length ? ` — ${a.options.length > 120 ? 'LISTA CERRADA (algunas opciones): ' + a.options.slice(0, 120).join(' | ') + ' … Escribe el valor más cercano; se ajustará a la lista.' : 'ELIGE EXACTAMENTE UNO DE: ' + a.options.join(' | ')}` : ''}${notaDeLargo(a)}`).join('\n');
      const r = await this.openai.chat.completions.create({
        model: modeloDeepseek(),
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'You are an AI that STRICTLY outputs valid JSON only.' },
          {
            role: 'user',
            content: `Completa los datos de la ficha de este producto para publicarlo en un marketplace. Usa TODA la información disponible.
Título: ${nombre}
Texto que escribió el cliente: ${contexto.textoCliente || '(ninguno)'}
Descripción redactada: ${descripcion}
Lo que se ve en las fotos: ${contexto.vision ? JSON.stringify(contexto.vision) : '(sin fotos analizadas)'}
Medidas y peso del paquete: ${contexto.medidas || 'no indicados'}
Datos ya conocidos: ${JSON.stringify(conocidos)}

Datos a completar:
${lista}

Reglas:
- Completa TODO dato que se pueda sacar o deducir razonablemente de la información de arriba: material, color, grupo de edad, contenido del empaque, cantidad de piezas, peso o medidas del producto, tipo, uso, país de origen si se menciona, etc. No te quedes corto: un dato que se puede deducir y queda vacío baja la calidad de la ficha.
- Los campos de nombre en otro idioma (inglés, chino…) se llenan traduciendo el título del producto.
- «Detalle de la condición»: si el producto es nuevo, "Producto nuevo".
- Garantías (meses o condiciones), certificaciones, números de serie, códigos EAN/UPC y datos legales: solo si el cliente los escribió; si no, null.
- Ignora las frases que nombran a un canal de venta (Mercado Libre, Falabella, Ripley, Amazon…), como «Garantía según las políticas de Mercado Libre»: son texto de OTRO canal, no un dato del producto. Nunca las copies a un dato.
- OBLIGATORIO que no se puede deducir: ESTIMA el valor más probable (con lista de opciones, la más cercana; si no, un valor genérico típico) y añade su nombre a "_estimated".
- Opcional que de verdad no se puede deducir: null. No inventes datos que cambian lo que compra el cliente (garantías, certificaciones).
- Si el dato lleva unidad de medida (peso, capacidad, garantía), escríbela junto al número (ej. "9 kg", "12 meses"), tal como indique su descripción.
- Si hay lista de opciones, el valor debe ser idéntico a una de ellas.
Responde solo un JSON: { "<nombre>": "valor", ..., "_estimated": ["nombre", ...] }`,
          },
        ],
      });
      const json = JSON.parse(r.choices[0]?.message?.content || '{}');
      const estimated: string[] = Array.isArray(json._estimated) ? json._estimated.map(String) : [];
      const values: Record<string, string> = {};
      for (const a of atributos) {
        const v = json[a.name];
        if (v === null || v === undefined || String(v).trim() === '') continue;
        // Un valor que nombra a un canal de venta es texto de ese canal, no un dato del producto.
        if (mencionaOtroCanal(v)) continue;
        const k = (t: string) => t.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
        if (a.options?.length) {
          // Exacta o, si no, la más cercana de la lista («madera de pino» → «Madera»).
          const valida = a.options.find(o => k(o) === k(String(v))) ?? opcionCercana(String(v), a.options);
          if (valida) values[a.name] = valida;
        } else if (a.valueType === 'number') {
          // Un campo numérico rechaza «3 niveles» o «20 platos»: se manda solo el número.
          const n = soloElNumero(String(v));
          if (n !== undefined) values[a.name] = n;
        } else {
          values[a.name] = String(v);
        }
      }
      acortarALoPermitido(values, atributos);
      // Cero datos puede ser normal (lo que queda son garantías o certificaciones que no se deducen): no se trata como fallo.
      return { values, estimated, error: undefined as string | undefined };
    } catch (error: any) {
      console.warn('[AiService] No se pudieron completar los atributos:', error);
      const motivo = String(error?.message ?? error ?? '').slice(0, 160);
      return { values: {} as Record<string, string>, estimated: [] as string[], error: (motivo || 'La IA no respondió.') as string | undefined };
    }
  }

  /**
   * «Llenar atributos» de Ripley: con la categoría YA elegida, completa únicamente los atributos que están vacíos. No elige ni
   * cambia la categoría, no toca lo que ya tiene valor y no reescribe el contenido. Los valores de lista se llevan a la escritura
   * exacta de Ripley; el que no tiene equivalente queda sin llenar (`sinEquivalente`). No guarda nada: devuelve los valores.
   */
  public rellenarAtributosDeRipley(e: Parameters<AiService['rellenarAtributosDeRipleySinContexto']>[0]) {
    return conUsoIa({ userId: e.userId, operacion: 'llenar-atributos-ripley' }, () => this.rellenarAtributosDeRipleySinContexto(e));
  }

  public async rellenarAtributosDeRipleySinContexto(e: {
    nombre: string;
    descripcion: string;
    categoryId: string;
    /** Lo que ya está escrito: no se vuelve a pedir ni se pisa. */
    actuales: Record<string, string>;
    fotos?: string[];
    visionGuardada?: any;
    userId?: string;
    /** Producto con variantes: los ejes, para que la IA entienda que es una publicación con varias opciones. */
    ejes?: EjeParaIA[];
    /** Lo que el producto ya sabe de sí mismo (material, medidas…). */
    datos?: Record<string, string>;
    textoCliente?: string;
    medidas?: string;
    marca?: string;
    color?: string;
  }): Promise<{ values: Record<string, string>; estimated: string[]; filled: number; total: number; sinEquivalente: string[]; sinValor: string[] }> {
    const esGrupo = !!e.ejes?.length;
    const requisitos = (await this.channelAttributes.requisitos('ripley', e.categoryId, e.userId, undefined, undefined, { todos: true })) ?? [];
    // En un grupo, los datos que definen la variante (color, talla…) se toman de cada variante: no se rellenan aquí.
    const aplicables = requisitos.filter((a) => !(esGrupo && a.isVariant));
    const listas = await this.channelAttributes.listasDeRipley(aplicables.map((a) => a.listCode ?? ''));

    const vision = e.visionGuardada ?? (e.fotos?.length ? await this.vision.analyze(e.fotos, { name: e.nombre, description: e.descripcion }) : null);
    const conOpciones = conOpcionesParaLaIa(aplicables, listas, [e.nombre, vision?.productType, ...(vision?.keywords ?? [])]);
    const vacios = conOpciones.filter((a) => !String(e.actuales?.[a.name] ?? '').trim());
    if (!vacios.length) return { values: {}, estimated: [], filled: 0, total: conOpciones.length, sinEquivalente: [], sinValor: [] };

    const descripcion = [e.descripcion, textoDeEjes(e.ejes), textoDeDatosConocidos(e.datos)].filter(Boolean).join('\n\n');
    const r = await this.completarAtributos(
      e.nombre, descripcion, vacios,
      { marca: e.marca, color: e.color },
      { textoCliente: e.textoCliente, vision, medidas: e.medidas },
    );
    const ajuste = ajustarAtributosDeRipley(r.values, conOpciones, listas);
    // Solo se devuelven los que estaban vacíos (nunca uno que ya tenía valor).
    const values = Object.fromEntries(Object.entries(ajuste.atributos).filter(([k, v]) => vacios.some((a) => a.name === k) && String(v ?? '').trim()));
    return {
      values: values as Record<string, string>,
      estimated: r.estimated.filter((n) => n in values),
      filled: Object.keys(values).length,
      total: conOpciones.length,
      sinEquivalente: ajuste.invalidos,
      // Los vacíos que la IA no pudo deducir (o cuyo valor no tiene equivalente en la lista de Ripley): los completa una persona.
      sinValor: vacios.filter((a) => !(a.name in values)).map((a) => a.name),
    };
  }

  /** Datos de las fotos que van al prompt como atributos ya conocidos. */
  private atributosDeVision(vision: ProductVision): Record<string, any> {
    const base: Record<string, any> = {
      tipo: vision.productType, marca: vision.brand, color: vision.color, material: vision.material, genero: vision.gender,
      ...vision.attributes,
    };
    return Object.fromEntries(Object.entries(base).filter(([, v]) => v));
  }

  /** Atributos obligatorios de cada canal que quedaron vacíos tras la generación. */
  public atributosFaltantes(generated: any, requirements: Record<string, CategoryAttribute[]>): Record<string, { name: string; description: string; options?: string[] }[]> {
    const faltantes: Record<string, { name: string; description: string; options?: string[] }[]> = {};
    for (const [marketplace, atributos] of Object.entries(requirements ?? {})) {
      const rellenos = generated?.[marketplace]?.attributes ?? {};
      const sinValor = atributos
        .filter((a) => a.isRequired)
        .filter((a) => {
          const v = rellenos[a.name];
          return v === null || v === undefined || String(v).trim() === '' || /^(null|n\/a|desconocido|no especificado)$/i.test(String(v).trim());
        })
        .map((a) => ({ name: a.name, description: a.description, ...(a.options?.length ? { options: a.options } : {}) }));
      if (sinValor.length) faltantes[marketplace] = sinValor;
    }
    return faltantes;
  }

  /**
   * PHASE A: The Categorizer
   * Builds a prompt asking the LLM to read the product and map it to our known Category IDs.
   */
  public buildCategorizationPrompt(
    productName: string,
    description: string,
    targetMarketplaces: string[],
    categoriesPerMarketplace: Record<string, MarketplaceCategory[]>,
  ): string {
    if (!targetMarketplaces || targetMarketplaces.length === 0) {
      throw new BadRequestException('At least one target marketplace must be specified.');
    }

    let prompt = `
Eres un experto clasificador de catálogo e-commerce.
Tu tarea es analizar el siguiente producto y asignarle la categoría MÁS ADECUADA de la lista pre-seleccionada para cada marketplace.
Las categorías ya fueron pre-filtradas semánticamente, elige la que mejor encaje.

**PRODUCTO:**
- Nombre: ${productName}
- Descripción: ${description}

**CATEGORÍAS CANDIDATAS (pre-filtradas por similitud semántica):**
`;

    let jsonStructureExpected = '';

    targetMarketplaces.forEach((marketplace) => {
      const candidates = categoriesPerMarketplace[marketplace.toLowerCase()] || [];
      if (candidates.length > 0) {
        prompt += `\n--- TARGET MARKETPLACE: ${marketplace.toUpperCase()} ---\n`;
        candidates.forEach((cat) => {
          prompt += `  ID: "${cat.categoryId}" -> Nombre: ${cat.name}\n`;
        });
        jsonStructureExpected += `  "${marketplace.toLowerCase()}_category_id": "<ID_elegido_de_la_lista_de_${marketplace}>",\n`;
      }
    });

    prompt += `
**INSTRUCCIÓN:**
Responde ÚNICAMENTE con un objeto JSON con esta estructura exacta:
{
${jsonStructureExpected}}

Elige el ID de categoría más apropiado de la lista. Si ninguna encaja, elige el más cercano.
`;

    return prompt;
  }

  /**
   * PHASE B: The Generator
   * Generates the dynamic prompt string by aggregating rules based on the user's selected marketplaces.
   */
  public buildDynamicPrompt(dto: GenerateListingsDto): string {
    const { productName, description, targetMarketplaces, extractedAttributes, categoryRequirements, estimateMissing } = dto;

    if (!targetMarketplaces || targetMarketplaces.length === 0) {
      throw new BadRequestException('At least one target marketplace must be specified.');
    }

    // 1. Empezamos con el "Core" (Contexto principal)
    let finalPrompt = `
Eres un experto redactor Copywriter de e - commerce y especialista en SEO para venta multicanal.
Tu tarea es tomar la siguiente información de un producto base y generar el contenido optimizado
estrictamente adaptado a las reglas de los lugares donde se va a publicar.

** PRODUCTO BASE:**
      - Nombre: ${productName}
    - Descripción del usuario: ${description}
${extractedAttributes ? '- Atributos extraídos: ' + JSON.stringify(extractedAttributes) : ''}
    `;

    // 2. Variables para acumular las reglas
    let dynamicInstructions = '';
    let dynamicJsonStructure = '';

    // 3. Iteramos por cada marketplace válido que nos enviaron
    let isFirst = true;

    for (const marketplace of targetMarketplaces) {
      const rules = MARKETPLACE_PROMPT_RULES[marketplace.toLowerCase()];

      if (rules) {
        // Obtenemos los requerimientos dinámicos de la categoría (si nos mandaron alguno para este marketplace)
        const reqsForMarketplace = categoryRequirements?.[marketplace.toLowerCase()];

        if (reqsForMarketplace && reqsForMarketplace.length > 0) {
          const required = reqsForMarketplace.filter((a: CategoryAttribute) => a.isRequired);
          const optional = reqsForMarketplace.filter((a: CategoryAttribute) => !a.isRequired);

          // Build structured attribute blocks for the LLM
          let attributeBlock = '';
          if (required.length > 0) {
            attributeBlock += `\n    ${estimateMissing
              ? '[OBLIGATORIOS — complétalos SIEMPRE. Si no se deduce del producto, ESTIMA el valor más probable (si hay lista de opciones, la más cercana; si no, un valor genérico típico) y añade el nombre de ese atributo a "_estimated"]'
              : '[OBLIGATORIOS — complétalos con la información del producto. Si NO se puede deducir con certeza, devuelve null: NUNCA inventes un valor]'}:\n`;
            attributeBlock += required.map((a: CategoryAttribute) =>
              `      • "${a.name}": ${a.description}${a.options?.length ? ` — ELIGE EXACTAMENTE UNO DE: ${a.options.join(' | ')}` : ` (ejemplo: "${a.example}")`}${notaDeLargo(a)}`
            ).join('\n');
          }
          if (optional.length > 0) {
            attributeBlock += `\n    [OPCIONALES — completa si puedes inferirlos del producto]:\n`;
            attributeBlock += optional.map((a: CategoryAttribute) =>
              `      ◦ "${a.name}": ${a.description}${a.options?.length ? ` — si lo completas, elige uno de: ${a.options.join(' | ')}` : ` (ejemplo: "${a.example}")`}${notaDeLargo(a)}`
            ).join('\n');
          }

          dynamicInstructions += rules.instructions + `
      - ATRIBUTOS DE CATEGORÍA:${attributeBlock}
    `;

          // Build JSON schema: required attrs always included, optional marked with nullable hint
          const requiredKeys = required.map((a: CategoryAttribute) => `"${a.name}": "${a.example}"`).join(', ');
          const optionalKeys = optional.map((a: CategoryAttribute) => `"${a.name}": "${a.example} (opcional)"`).join(', ');
          const allKeys = [requiredKeys, optionalKeys, estimateMissing ? '"_estimated": ["NOMBRE_DEL_ATRIBUTO_ESTIMADO"]' : ''].filter(Boolean).join(', ');
          const dynamicAttributesKeys = allKeys;

          // Inyectamos el nodo "attributes" justo antes de cerrar la llave final del esquema de este marketplace
          const modifiedJsonStructure = rules.jsonStructure.replace(
            /\}$/,
            `, "attributes": { ${dynamicAttributesKeys} }
  }`
          );

          if (isFirst) {
            dynamicJsonStructure += modifiedJsonStructure;
            isFirst = false;
          } else {
            dynamicJsonStructure += ',\n      ' + modifiedJsonStructure;
          }

        } else {
          // Si no hay requerimientos dinámicos, inyectamos las reglas base
          dynamicInstructions += rules.instructions + '\n';

          if (isFirst) {
            dynamicJsonStructure += rules.jsonStructure;
            isFirst = false;
          } else {
            dynamicJsonStructure += ',\n      ' + rules.jsonStructure;
          }
        }
      } else {
        // Opcional: Podrías hacer un throw de BadRequest si manda un marketplace no soportado
        console.warn(`[AiService] Marketplace '${marketplace}' not found in constants.`);
      }
    }

    // 4. Armamos el footer con exigencias del formato de salida
    finalPrompt += `
--------------------------------------------------------------------------------------
** AQUÍ ESTÁN LAS REGLAS ESTRICTAS PARA CADA MARKETPLACE SOLICITADO:**
  ${dynamicInstructions}

**== FORMATO EXACTO DE RESPUESTA ==**
  Debes devolver ÚNICA Y OBLIGATORIAMENTE un JSON válido(sin etiquetas markdown \`\`\`json ni texto extra fuera de las llaves)
con esta estructura exacta:
{
  ${dynamicJsonStructure}
}
    `;

    return finalPrompt;
  }
}

/** Medidas del paquete que devuelve la IA → números seguros (cm enteros, kg), o null si no sirven. */
export function normalizarPaquete(crudo: any): { width: number; length: number; height: number; weight: number; fromClient: boolean } | null {
  if (!crudo || typeof crudo !== 'object') return null;
  const dim = (v: any) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.min(Math.max(Math.round(n), 1), 200) : null;
  };
  const peso = Number(crudo.packageWeight);
  const width = dim(crudo.packageWidth), length = dim(crudo.packageLength), height = dim(crudo.packageHeight);
  if (!width || !length || !height || !Number.isFinite(peso) || peso <= 0) return null;
  return { width, length, height, weight: Math.min(Math.round(peso * 1000) / 1000, 70), fromClient: crudo.fromClient === true };
}
