import { Injectable, Logger } from '@nestjs/common';
import OpenAI from 'openai';
import { conUsoIa, medirUso } from './uso-ia/uso-ia';
import { normalizar } from '../products/variantes';
import { esCodigoGs1 } from '../products/upc';

/** Lo que la IA puede ver en las fotos de un producto. */
export interface ProductVision {
    /** Qué es, en pocas palabras: «juego de sábanas», «zapatillas running». */
    productType: string;
    /** Título comercial sugerido, en español. */
    suggestedName: string;
    /** Descripción corta basada solo en lo que se ve. */
    description: string;
    brand: string | null;
    color: string | null;
    material: string | null;
    /** Hombre, mujer, niños, unisex… si se deduce. */
    gender: string | null;
    /** Palabras clave para buscar la categoría. */
    keywords: string[];
    /** Otros datos visibles (estampado, cantidad de piezas, texto del empaque…). */
    attributes: Record<string, string>;
    /** 0 a 1: qué tan segura está la IA de lo que identificó. */
    confidence: number;
    /** Los números del código de barras del empaque, si se leen completos y su dígito de control es correcto. */
    barcode?: string | null;
}

export const MAX_IMAGES = 4;

const SYSTEM = `Eres un catalogador experto de productos para marketplaces de Latinoamérica.
Observas las fotos de un producto y describes SOLO lo que se ve o se lee en ellas (etiquetas, empaque, logos).
Reglas estrictas:
- No inventes datos. Si algo no se ve o no se puede deducir, devuelve null.
- La marca solo si aparece escrita o es inconfundible.
- Responde únicamente con un JSON válido, en español.`;

const FORMATO = `Devuelve exactamente este JSON:
{
  "productType": "string",
  "suggestedName": "string (título comercial claro, sin mayúsculas sostenidas)",
  "description": "string (2-3 frases con lo que se ve)",
  "brand": "string o null",
  "color": "string o null",
  "material": "string o null",
  "gender": "string o null",
  "keywords": ["string"],
  "attributes": { "nombre del dato": "valor" },
  "barcode": "string o null (los números impresos debajo del código de barras, solo si se leen TODOS con claridad; si falta o no se distingue uno, null)",
  "confidence": 0.0
}`;

/** Convierte lo que devuelva el modelo en algo seguro de usar. */
export function normalizarVision(crudo: any): ProductVision | null {
    if (!crudo || typeof crudo !== 'object') return null;
    const texto = (v: any): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const productType = texto(crudo.productType);
    const suggestedName = texto(crudo.suggestedName);
    if (!productType && !suggestedName) return null;

    const attributes: Record<string, string> = {};
    if (crudo.attributes && typeof crudo.attributes === 'object') {
        for (const [k, v] of Object.entries(crudo.attributes)) {
            const valor = texto(v);
            if (valor && k.trim()) attributes[k.trim()] = valor;
        }
    }
    const confianza = Number(crudo.confidence);

    return {
        productType: productType ?? suggestedName!,
        suggestedName: suggestedName ?? productType!,
        description: texto(crudo.description) ?? '',
        brand: texto(crudo.brand),
        color: texto(crudo.color),
        material: texto(crudo.material),
        gender: texto(crudo.gender),
        keywords: Array.isArray(crudo.keywords) ? crudo.keywords.map(texto).filter(Boolean) as string[] : [],
        attributes,
        confidence: Number.isFinite(confianza) ? Math.min(Math.max(confianza, 0), 1) : 0,
        // Un número mal leído casi nunca cumple el dígito de control: así no se guarda uno inventado o incompleto.
        barcode: (() => { const c = String(crudo.barcode ?? '').replace(/[\s-]/g, ''); return esCodigoGs1(c) ? c : null; })(),
    };
}


/** Lo que la IA concluye sobre si el producto se vende en varias versiones (colores, tallas, modelos…). */
export interface DeteccionDeVariantes {
    nivel: 'alta' | 'media' | 'baja' | 'ninguna';
    /** Solo se recomienda con evidencia concreta: nivel alto o medio y algún eje con al menos dos valores. */
    recomendar: boolean;
    ejes: { name: string; values: string[]; evidence: string }[];
    /** Qué valor de cada eje muestra cada foto (índice desde 1), o null si la foto no es de un valor concreto. */
    fotos: { indice: number; valores: Record<string, string> | null }[];
    resumen: string;
}

const MAX_FOTOS_DETECCION = 8;

const SISTEMA_DETECTOR = `Eres un revisor de catálogo para marketplaces. Decides si un producto se vende en VARIAS versiones
(colores, tallas, modelos, personajes, medidas…) mirando todas las fotos, leyendo cualquier texto que aparezca en ellas
(carteles, etiquetas, muestras de color, tablas de tallas) y el texto del cliente.
Reglas estrictas:
- Solo cuenta lo que se ve o se lee. Cita la evidencia concreta (qué foto, qué frase).
- Un solo artículo con varios colores en su diseño (rayas, estampado) NO son variantes.
- Un conjunto de piezas distintas que se venden juntas NO son variantes.
- Las tallas o medidas solo cuentan si un texto las ofrece como opciones.
- Si hay dudas, baja el nivel: es preferible no sugerir a sugerir sin base.
- Responde únicamente con un JSON válido, en español.`;

const FORMATO_DETECTOR = `Devuelve exactamente este JSON:
{
  "nivel": "alta" | "media" | "baja" | "ninguna",
  "ejes": [ { "nombre": "Color", "valores": ["Azul", "Negro"], "evidencia": "El texto de la foto 1 dice «disponible en azul y negro»" } ],
  "fotos": [ { "foto": 1, "valores": { "Color": "Azul" } } ],
  "resumen": "una frase"
}
En "fotos" pon el valor que muestra cada foto o null si la foto no corresponde a un valor concreto. Máximo 3 ejes y 12 valores por eje.`;

/** Convierte lo que devuelva el modelo en algo seguro de usar. */
export function normalizarDeteccion(crudo: any, totalFotos = MAX_FOTOS_DETECCION): DeteccionDeVariantes {
    const vacio: DeteccionDeVariantes = { nivel: 'ninguna', recomendar: false, ejes: [], fotos: [], resumen: '' };
    if (!crudo || typeof crudo !== 'object') return vacio;
    const texto = (v: any): string => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');

    const ejes: DeteccionDeVariantes['ejes'] = [];
    const nombres = new Set<string>();
    for (const e of Array.isArray(crudo.ejes) ? crudo.ejes : []) {
        const name = texto(e?.nombre).slice(0, 50);
        if (!name || nombres.has(name.toLowerCase()) || ejes.length >= 3) continue;
        nombres.add(name.toLowerCase());
        const vistos = new Set<string>();
        const values: string[] = [];
        for (const v of Array.isArray(e?.valores) ? e.valores : []) {
            const valor = texto(v).slice(0, 60);
            if (valor && !vistos.has(valor.toLowerCase()) && values.length < 12) { vistos.add(valor.toLowerCase()); values.push(valor); }
        }
        if (values.length) ejes.push({ name, values, evidence: texto(e?.evidencia).slice(0, 300) });
    }

    const fotos: DeteccionDeVariantes['fotos'] = [];
    for (const f of Array.isArray(crudo.fotos) ? crudo.fotos : []) {
        const indice = Number(f?.foto);
        if (!Number.isInteger(indice) || indice < 1 || indice > totalFotos) continue;
        let valores: Record<string, string> | null = null;
        if (f?.valores && typeof f.valores === 'object') {
            const limpios: Record<string, string> = {};
            for (const [eje, valor] of Object.entries(f.valores)) {
                const dueno = ejes.find((x) => x.name.toLowerCase() === String(eje).trim().toLowerCase());
                const v = texto(valor);
                const oficial = dueno?.values.find((x) => x.toLowerCase() === v.toLowerCase());
                if (dueno && oficial) limpios[dueno.name] = oficial;
            }
            if (Object.keys(limpios).length) valores = limpios;
        }
        fotos.push({ indice, valores });
    }

    let nivel: DeteccionDeVariantes['nivel'] = ['alta', 'media', 'baja', 'ninguna'].includes(crudo.nivel) ? crudo.nivel : 'ninguna';
    const recomendar = (nivel === 'alta' || nivel === 'media') && ejes.some((e) => e.values.length >= 2);
    if (!recomendar && (nivel === 'alta' || nivel === 'media')) nivel = 'baja';
    return { nivel, recomendar, ejes: recomendar ? ejes : [], fotos: recomendar ? fotos : [], resumen: texto(crudo.resumen).slice(0, 300) };
}


/** Una familia de ofertas del mismo producto de la que se quiere saber el color de cada una. */
export interface FamiliaParaColores {
    parentSku: string;
    fichas: { sku: string; nombre: string; imagen: string }[];
}
export interface ColoresDeFamilia {
    parentSku: string;
    /** SKU de la oferta → color. Vacío si la IA no pudo distinguirlos con seguridad. */
    colores: Record<string, string>;
}

const MAX_PALABRAS_DE_COLOR = 3;

/**
 * Valida lo que devuelva la IA: cada oferta debe traer un color corto y TODOS deben ser distintos entre sí. Si falla algo, la
 * familia queda sin sugerencia (nunca se completa a medias ni se inventa).
 */
export function normalizarColores(crudo: any, skus: string[]): Record<string, string> {
    const lista: any[] = Array.isArray(crudo?.fotos) ? crudo.fotos : [];
    const colores: Record<string, string> = {};
    const vistos = new Set<string>();
    for (let i = 0; i < skus.length; i++) {
        // La IA responde por número de foto (1, 2, 3…): el número manda, no un SKU que pudiera inventar.
        const f = lista.find((x) => Number(x?.foto) === i + 1);
        const bruto = typeof f?.color === 'string' ? f.color.trim().replace(/\s+/g, ' ') : '';
        if (!bruto || bruto.length > 30 || bruto.split(' ').length > MAX_PALABRAS_DE_COLOR) return {};
        const color = bruto.charAt(0).toUpperCase() + bruto.slice(1).toLowerCase();
        if (vistos.has(normalizar(color))) return {};
        vistos.add(normalizar(color));
        colores[skus[i]] = color;
    }
    return colores;
}

const SISTEMA_COLORES = `Eres un revisor de catálogo. Recibes una foto por cada versión de un mismo producto que solo cambia de COLOR.
Di el color principal que muestra cada foto, en español, con una o dos palabras (por ejemplo «Rosado», «Azul marino»).
Reglas estrictas:
- Cada foto debe llevar un color distinto de las demás. Si dos fotos parecen del mismo color, o no distingues el color de alguna, devuelve null en esa foto.
- No uses nombres de marca ni de estampado: solo el color predominante.
- Responde únicamente con un JSON válido.`;

/**
 * Mira las fotos del producto y extrae lo que el cliente no escribió.
 * Nunca lanza: si falla, el flujo sigue con lo que el cliente haya escrito.
 */
@Injectable()
export class ProductVisionService {
    private readonly logger = new Logger(ProductVisionService.name);
    private client: OpenAI | null = null;

    private get openai(): OpenAI {
        if (!this.client) this.client = medirUso(new OpenAI({ apiKey: process.env.OPENAI_API_KEY }), 'openai');
        return this.client;
    }

    /**
     * Filtro previo a crear un producto: ¿parece venderse en varias versiones? Lee también el texto que aparezca dentro de
     * las fotos («disponible en azul y negro»). Nunca lanza: si falla devuelve null y la creación sigue como producto simple.
     */
    detectarVariantes(imageUrls: string[], textoDelCliente?: string, userId?: string): Promise<DeteccionDeVariantes | null> {
        return conUsoIa({ userId, operacion: 'detectar-variantes' }, () => this.detectarVariantesSinContexto(imageUrls, textoDelCliente));
    }

    private async detectarVariantesSinContexto(imageUrls: string[], textoDelCliente?: string): Promise<DeteccionDeVariantes | null> {
        // Direcciones web o imágenes en base64 (el detector corre antes de subir las fotos a ningún lado).
        const urls = (imageUrls ?? []).filter((u) => /^(https?:\/\/|data:image\/)/i.test(u)).slice(0, MAX_FOTOS_DETECCION);
        const texto = (textoDelCliente ?? '').trim().slice(0, 1500);
        if (!urls.length && !texto) return null;
        try {
            const respuesta = await this.openai.chat.completions.create({
                model: process.env.VISION_MODEL || 'gpt-4o-mini',
                response_format: { type: 'json_object' },
                temperature: 0,
                messages: [
                    { role: 'system', content: SISTEMA_DETECTOR },
                    {
                        role: 'user',
                        content: [
                            { type: 'text', text: `${texto ? `Texto del cliente: ${texto}\n\n` : ''}Hay ${urls.length} foto(s), numeradas en el orden en que llegan.\n${FORMATO_DETECTOR}` },
                            ...urls.map((url) => ({ type: 'image_url' as const, image_url: { url, detail: 'high' as const } })),
                        ],
                    },
                ],
            });
            return normalizarDeteccion(JSON.parse(respuesta.choices[0]?.message?.content || '{}'), urls.length);
        } catch (error: any) {
            this.logger.warn(`No se pudo comprobar si el producto tiene variantes: ${error?.message}`);
            return null;
        }
    }


    /**
     * Sugiere el color de cada oferta de una familia mirando su foto. Solo es una sugerencia: la persona la revisa antes de aplicarla.
     * Nunca lanza: si falla o no es concluyente, esa familia sale con los colores vacíos.
     */
    async coloresDeFotos(familias: FamiliaParaColores[]): Promise<ColoresDeFamilia[]> {
        return Promise.all(familias.map(async (fam): Promise<ColoresDeFamilia> => {
            const fichas = fam.fichas.filter((f) => /^https:\/\//i.test(f.imagen ?? ''));
            if (fichas.length < 2 || fichas.length !== fam.fichas.length) return { parentSku: fam.parentSku, colores: {} };
            try {
                const respuesta = await this.openai.chat.completions.create({
                    model: process.env.VISION_MODEL || 'gpt-4o-mini',
                    response_format: { type: 'json_object' },
                    temperature: 0,
                    messages: [
                        { role: 'system', content: SISTEMA_COLORES },
                        {
                            role: 'user',
                            content: [
                                { type: 'text', text: `Hay ${fichas.length} fotos, numeradas en el orden en que llegan. Devuelve exactamente este JSON: { "fotos": [ { "foto": 1, "color": "Rosado" } ] }` },
                                ...fichas.map((f) => ({ type: 'image_url' as const, image_url: { url: f.imagen, detail: 'low' as const } })),
                            ],
                        },
                    ],
                });
                const crudo = JSON.parse(respuesta.choices[0]?.message?.content || '{}');
                return { parentSku: fam.parentSku, colores: normalizarColores(crudo, fichas.map((f) => f.sku)) };
            } catch (error: any) {
                this.logger.warn(`No se pudieron sugerir colores para ${fam.parentSku}: ${error?.message}`);
                return { parentSku: fam.parentSku, colores: {} };
            }
        }));
    }

    /**
     * Mira la foto de cada variante y elige, de la lista de un canal, la opción válida que mejor corresponde a su color (o talla) real.
     * Se usa solo cuando el texto no alcanzó. Solo sugiere: la persona confirma. Nunca lanza; sin respuesta clara, esa variante vuelve con opción null.
     */
    async elegirOpcionesPorFoto(entrada: { producto: string; dato: string; opciones: string[]; items: { valor: string; imagen: string }[] }): Promise<{ valor: string; opcion: string | null; motivo: string }[]> {
        const items = entrada.items.filter((i) => /^https?:\/\//i.test(i.imagen ?? '')).slice(0, 24);
        if (!items.length || !entrada.opciones.length) return [];
        try {
            const respuesta = await this.openai.chat.completions.create({
                model: process.env.VISION_MODEL || 'gpt-4o-mini',
                response_format: { type: 'json_object' },
                temperature: 0,
                messages: [
                    { role: 'system', content: `Eres un revisor de catálogo. Cada foto es una versión de un mismo producto («${entrada.producto}»). La persona escribió un valor para el dato «${entrada.dato}» que el canal de venta no tiene en su lista.
Mira la foto, identifica el ${entrada.dato.toLowerCase()} real y elige UNA opción de la lista que mejor lo represente.
Cómo decidir: usa el nombre que escribió la persona (puede ser un estampado o un nombre comercial: «Leopardo», «Vaca», «Nude») junto con el color que realmente se ve en la foto, y elige el color de la lista más parecido a lo que se ve. Para un estampado, elige el color predominante.
Reglas estrictas:
- Solo puedes elegir entre las opciones de la lista dada. La opción debe ser EXACTAMENTE una de ellas, escrita igual; nunca inventes ni adaptes una.
- Si ninguna representa razonablemente lo que ves, devuelve null.
- Si dos fotos son de tonos distintos y la lista tiene opciones distintas que los distinguen, usa opciones distintas.
- "motivo": una frase corta en español.
- Responde únicamente con un JSON válido.` },
                    {
                        role: 'user',
                        content: [
                            { type: 'text', text: `Lista de opciones válidas: ${JSON.stringify(entrada.opciones)}\nHay ${items.length} foto(s) numeradas en orden. Valores que escribió la persona: ${items.map((i, n) => `${n + 1}=${i.valor}`).join('; ')}.\nDevuelve: { "fotos": [ { "foto": 1, "opcion": "…" o null, "motivo": "…" } ] }` },
                            ...items.map((i) => ({ type: 'image_url' as const, image_url: { url: i.imagen, detail: 'low' as const } })),
                        ],
                    },
                ],
            });
            const crudo = JSON.parse(respuesta.choices[0]?.message?.content || '{}');
            const lista: any[] = Array.isArray(crudo?.fotos) ? crudo.fotos : [];
            return items.map((i, n) => {
                const f = lista.find((x) => Number(x?.foto) === n + 1);
                const elegida = typeof f?.opcion === 'string' ? entrada.opciones.find((o) => normalizar(o) === normalizar(f.opcion)) ?? null : null;
                return { valor: i.valor, opcion: elegida, motivo: typeof f?.motivo === 'string' ? f.motivo.slice(0, 160) : '' };
            });
        } catch (error: any) {
            this.logger.warn(`No se pudieron elegir opciones mirando las fotos: ${error?.message}`);
            return [];
        }
    }

    /**
     * Elige la categoría de una tienda (WooCommerce) entre las que ya tiene, mirando el nombre, la descripción y la foto principal.
     * Solo puede devolver el id de una categoría de la lista; si ninguna encaja, null.
     */
    async elegirCategoriaDeLista(entrada: { producto: string; descripcion?: string | null; imagen?: string | null; categorias: { id: number; ruta: string }[] }): Promise<{ id: number | null; motivo: string }> {
        if (!entrada.categorias.length) return { id: null, motivo: '' };
        const imagen = /^https?:\/\//i.test(entrada.imagen ?? '') ? String(entrada.imagen) : null;
        try {
            const respuesta = await this.openai.chat.completions.create({
                model: process.env.VISION_MODEL || 'gpt-4o-mini',
                response_format: { type: 'json_object' },
                temperature: 0,
                messages: [
                    { role: 'system', content: `Eres un experto en catálogos de tiendas online. Debes elegir en qué categoría de una tienda WooCommerce va un producto.
Reglas estrictas:
- Solo puedes elegir UNA categoría de la lista dada y debes devolver su "id" tal cual.
- Elige la más específica que describa lo que ES el producto (su tipo), usando el nombre, la descripción y la foto. No te dejes llevar por el color, la marca ni el estampado.
- Si ninguna categoría de la lista representa razonablemente el producto, devuelve null. Nunca inventes una.
- "motivo": una frase corta en español.
- Responde únicamente con un JSON válido: { "id": número o null, "motivo": "…" }` },
                    {
                        role: 'user',
                        content: [
                            { type: 'text', text: `Categorías de la tienda (id · ruta): ${JSON.stringify(entrada.categorias.map((c) => `${c.id} · ${c.ruta}`))}\n\nProducto: ${entrada.producto}\nDescripción: ${String(entrada.descripcion ?? '').slice(0, 500)}` },
                            ...(imagen ? [{ type: 'image_url' as const, image_url: { url: imagen, detail: 'low' as const } }] : []),
                        ],
                    },
                ],
            });
            const crudo = JSON.parse(respuesta.choices[0]?.message?.content || '{}');
            const id = Number(crudo?.id);
            const valida = Number.isFinite(id) && entrada.categorias.some((c) => c.id === id);
            return { id: valida ? id : null, motivo: typeof crudo?.motivo === 'string' ? crudo.motivo.slice(0, 160) : '' };
        } catch (error: any) {
            this.logger.warn(`No se pudo elegir la categoría de WooCommerce con IA: ${error?.message}`);
            return { id: null, motivo: '' };
        }
    }

    async analyze(imageUrls: string[], hint?: { name?: string; description?: string }): Promise<ProductVision | null> {
        const urls = (imageUrls ?? []).filter((u) => /^https?:\/\//i.test(u)).slice(0, MAX_IMAGES);
        if (!urls.length) return null;

        const contexto = [hint?.name && `Nombre indicado por el cliente: ${hint.name}`, hint?.description && `Descripción del cliente: ${hint.description}`]
            .filter(Boolean)
            .join('\n');

        try {
            const respuesta = await this.openai.chat.completions.create({
                model: process.env.VISION_MODEL || 'gpt-4o-mini',
                response_format: { type: 'json_object' },
                temperature: 0.2,
                messages: [
                    { role: 'system', content: SYSTEM },
                    {
                        role: 'user',
                        content: [
                            { type: 'text', text: `${contexto ? contexto + '\n\n' : ''}Analiza las fotos de este producto.\n${FORMATO}` },
                            ...urls.map((url) => ({ type: 'image_url' as const, image_url: { url, detail: 'low' as const } })),
                        ],
                    },
                ],
            });
            return normalizarVision(JSON.parse(respuesta.choices[0]?.message?.content || '{}'));
        } catch (error: any) {
            this.logger.warn(`No se pudieron analizar las fotos: ${error?.message}`);
            return null;
        }
    }
}
