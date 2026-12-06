import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Product } from '../../products/entities/product.entity';
import { ListingLink } from '../entities/listing-link.entity';
import { SyncScope, SyncService } from '../sync.service';
import { EcommerceSyncService } from '../channels/ecommerce-sync.service';
import { preciosParaCanal } from '../precios-por-canal';
import { AtributoIntercorp, CategoriaIntercorp, IntercorpApiService } from './intercorp-api.service';
import { IntercorpAtributosService } from './intercorp-atributos.service';
import { armarProductoIntercorp, DatosParaIntercorp, upcInterno } from './producto-intercorp';

/** Enviar productos a Intercorp está apagado hasta probarlo con la cuenta real. Se enciende con INTERCORP_PUBLISH_ENABLED=true. */
export const publicacionIntercorpEncendida = () => process.env.INTERCORP_PUBLISH_ENABLED === 'true';

const normal = (t: unknown) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const texto = (v: unknown) => (v === undefined || v === null ? '' : String(v).trim());
const html = (t: string) => (/<\/?[a-z][a-z0-9]*(\s[^>]*)?>/i.test(t) ? t : t.split(/\n{2,}/).map((p) => `<p>${p.replace(/</g, '&lt;')}</p>`).join(''));

export interface VistaPreviaIntercorp {
    puedeEnviar: boolean;
    envioEncendido: boolean;
    errores: string[];
    avisos: string[];
    yaEnIntercorp: boolean;
    resumen: {
        nombre: string;
        upc: string | null;
        upcSeGenera: boolean;
        precio: number | null;
        precioOferta: number | null;
        stock: number;
        categoria: string | null;
        marca: string | null;
        tiendas: string[];
        fotos: number;
        atributos: { nombre: string; valor: string; obligatorio: boolean }[];
    };
}

/**
 * Crear un producto de Synkro en Intercorp (Plaza Vea, Oechsle, Promart…), igual que lo hace su portal. Intercorp no admite variantes:
 * cada producto va suelto con su UPC (el EAN del producto en Synkro; si no tiene, se genera uno interno). La descripción es la ficha HTML.
 * Primero la vista previa (no envía nada); publicar sube las fotos y crea el producto, que queda en revisión de Intercorp.
 */
@Injectable()
export class IntercorpPublicacionService {
    private readonly logger = new Logger('IntercorpPublicacion');
    /** Marcas ya encontradas en Intercorp (por nombre): en una carga masiva no se busca la misma marca en cada producto. */
    private readonly marcasVistas = new Map<string, { marca: { id: string; name: string }; hasta: number }>();

    constructor(
        private readonly sync: SyncService,
        private readonly ecommerce: EcommerceSyncService,
        private readonly api: IntercorpApiService,
        private readonly atributosGuardados: IntercorpAtributosService,
        @InjectRepository(Product) private readonly products: Repository<Product>,
        @InjectRepository(ListingLink) private readonly links: Repository<ListingLink>,
    ) {}

    async vistaPrevia(scope: SyncScope, productId: string, connectionId?: string): Promise<VistaPreviaIntercorp> {
        return (await this.armar(scope, productId, connectionId)).vista;
    }

    private async armar(scope: SyncScope, productId: string, connectionId?: string) {
        const product = await this.sync.findScopedProduct(scope, productId);
        const conFotos = await this.products.findOne({ where: { id: product.id }, relations: { images: true } });
        const connection = await this.sync.resolveConnection(scope.storeId, 'intercorp', connectionId);
        const auth = this.ecommerce.authOf(connection);
        const a = ((product.aiAttributes as any) ?? {}) as Record<string, any>;
        const propios = (a.intercorp ?? {}) as Record<string, any>;
        const errores: string[] = [];
        const avisos: string[] = [];

        const enlace = await this.links.findOne({ where: { product: { id: product.id }, connection: { id: connection.id }, marketplace: 'intercorp' } });
        const yaEnIntercorp = !!enlace && !!enlace.externalId && enlace.syncStatus !== 'removed';
        if (yaEnIntercorp) errores.push('Este producto ya está en Intercorp (enlazado). Para cambiarlo se edita allá por ahora.');

        // Categoría elegida (por la IA o a mano) y su ruta guardada.
        const categoryId = texto((product.marketplaceIds as any)?.intercorp_category_id);
        let categoria: CategoriaIntercorp | null = null;
        if (categoryId) {
            const filas: { name: string }[] = await this.products.manager.query(
                `SELECT name FROM marketplace_categories WHERE marketplace = 'intercorp' AND "categoryId" = $1 LIMIT 1`, [categoryId]);
            const ruta = filas[0]?.name ?? '';
            categoria = { id: categoryId, name: ruta.split('/').filter(Boolean).pop() ?? ruta, namePath: ruta, path: '', parentId: null };
        } else {
            errores.push('Falta la categoría de Intercorp: genera el contenido con la IA marcando Intercorp, o elígela.');
        }

        // Lo que Intercorp pide de la categoría y dónde se puede vender (consultas de solo lectura).
        let atributos: AtributoIntercorp[] = [];
        let tiendas: { id: string; name: string; code: string; accountName: string }[] = [];
        if (categoria) {
            try {
                // Lo guardado de la categoría (al instante); se compara con Intercorp en segundo plano.
                const guardada = await this.atributosGuardados.obtener(categoria.id, scope.userId);
                if (!guardada) throw new Error('Intercorp no respondió');
                atributos = guardada.atributos;
                tiendas = guardada.tiendas;
            } catch (error: any) {
                errores.push(`No se pudo leer la categoría en Intercorp: ${error?.message}`);
            }
        }

        // La marca tiene que existir en Intercorp, con su id.
        const nombreMarca = texto(propios.brand) || texto(a.brand) || 'GENÉRICO';
        let marca: { id: string; name: string } | null = null;
        try {
            const vista = this.marcasVistas.get(normal(nombreMarca));
            if (vista && vista.hasta > Date.now()) marca = vista.marca;
            else {
                const encontradas = await this.api.marcas(auth, nombreMarca.slice(0, 40));
                marca = encontradas.find((m) => normal(m.name) === normal(nombreMarca)) ?? null;
                if (marca) this.marcasVistas.set(normal(nombreMarca), { marca, hasta: Date.now() + 24 * 3600 * 1000 });
            }
            if (!marca) errores.push(`La marca «${nombreMarca}» no existe en Intercorp. Usa una que exista (o «GENÉRICO») o pide a Intercorp que la cree.`);
        } catch (error: any) {
            errores.push(`No se pudo comprobar la marca en Intercorp: ${error?.message}`);
        }

        const ean = texto(a.ean) || texto(a.gtin);
        const precios = preciosParaCanal(product as any, enlace as any);
        const promo = precios.promo;
        const valores: Record<string, string> = {};
        // Primero los atributos generales del producto (color, modelo…) y encima los de Intercorp.
        for (const [k, v] of Object.entries(a)) if (typeof v === 'string' || typeof v === 'number') valores[k] = String(v);
        for (const [k, v] of Object.entries((a.intercorp_attributes ?? {}) as Record<string, any>)) if (v !== null && v !== undefined) valores[k] = String(v);

        const descripcion = texto(a.descriptionHtml) || texto(propios.description) || texto(product.aiDescription) || texto(product.description);
        const datos: DatosParaIntercorp = {
            cuenta: '',
            nombre: (texto(propios.name) || texto(product.aiTitle) || texto(product.name)).slice(0, 150),
            descripcionHtml: descripcion ? html(descripcion) : '',
            upc: ean || upcInterno(new Date(), Math.floor(Math.random() * 10000)),
            precio: Number(precios.price),
            precioOferta: promo ? Number(promo.salePrice) : null,
            ofertaDesde: promo?.start ?? null,
            ofertaHasta: promo?.end ?? null,
            stock: Number(product.stock) || 0,
            alto: product.packageHeight != null ? Number(product.packageHeight) : null,
            ancho: product.packageWidth != null ? Number(product.packageWidth) : null,
            largo: product.packageLength != null ? Number(product.packageLength) : null,
            pesoKg: product.packageWeight != null ? Number(product.packageWeight) : null,
            imagenes: (conFotos?.images ?? []).map((i) => i.url).filter((u) => /^https?:\/\//.test(u ?? '')),
            categoria: categoria ?? { id: '', name: '', namePath: '', path: '', parentId: null },
            marca: marca ?? { id: '', name: '' },
            tiendas,
            atributos,
            valores,
        };
        const armado = armarProductoIntercorp(datos);
        // Las fotos todavía no están subidas: el armado las cuenta por su dirección original.
        errores.push(...armado.errores.filter((e) => !errores.includes(e) && !(!categoria && (e.startsWith('Falta la categoría') || e.startsWith('La categoría no se puede vender'))) && !(e.startsWith('Falta la marca') && !marca)));
        avisos.push(...armado.avisos);
        if (!ean) avisos.push(`El producto no tiene UPC/EAN: al publicar se le asigna ${datos.upc} y queda guardado como su EAN.`);

        const vista: VistaPreviaIntercorp = {
            puedeEnviar: !errores.length && publicacionIntercorpEncendida(),
            envioEncendido: publicacionIntercorpEncendida(),
            errores,
            avisos,
            yaEnIntercorp,
            resumen: {
                nombre: datos.nombre,
                upc: datos.upc,
                upcSeGenera: !ean,
                precio: datos.precio || null,
                precioOferta: datos.precioOferta ?? null,
                stock: datos.stock,
                categoria: categoria?.namePath ?? null,
                marca: marca?.name ?? nombreMarca,
                tiendas: tiendas.map((t) => t.name),
                fotos: datos.imagenes.length,
                atributos: (armado.cuerpo?.productSpecifications ?? []).map((s: any) => ({
                    nombre: s.name, valor: s.specificationFieldValues?.[0]?.value ?? '', obligatorio: !!s.isRequired,
                })),
            },
        };
        return { vista, datos, product, connection, auth, ean };
    }

    /** Sube las fotos y crea el producto en Intercorp. Solo con el interruptor encendido y confirmación expresa. */
    async publicar(scope: SyncScope, productId: string, opciones: { confirmar?: boolean; connectionId?: string }) {
        if (opciones.confirmar !== true) throw new BadRequestException('Falta la confirmación expresa para enviar a Intercorp.');
        const { vista, datos, product, connection, auth, ean } = await this.armar(scope, productId, opciones.connectionId);
        if (!vista.envioEncendido) throw new BadRequestException('Enviar a Intercorp está apagado en el servidor (INTERCORP_PUBLISH_ENABLED). Revisa la vista previa; para enviar hay que encenderlo.');
        if (vista.errores.length) throw new BadRequestException(vista.errores.join(' '));

        // La cuenta del vendedor (MAGNUSIMPORT…) es la que Intercorp pone en sus productos.
        datos.cuenta = String(connection.externalUserId && !/^\d+$/.test(connection.externalUserId) ? connection.externalUserId : '');
        if (!datos.cuenta) {
            const lectura = await this.api.listListings(auth).catch(() => null);
            datos.cuenta = lectura?.rows.find((f) => f.cuenta)?.cuenta ?? '';
        }
        if (!datos.cuenta) throw new BadRequestException('No se pudo saber el nombre de la cuenta en Intercorp (hace falta al menos un producto ya publicado allá).');

        const subidas: string[] = [];
        for (const [i, url] of datos.imagenes.slice(0, 10).entries()) {
            subidas.push(await this.api.subirFoto(url, `${datos.upc}-${i + 1}`));
        }
        datos.imagenes = subidas;
        const armado = armarProductoIntercorp(datos);
        if (!armado.cuerpo) throw new BadRequestException(armado.errores.join(' '));

        const respuesta = await this.api.crearProducto(auth, armado.cuerpo);
        const creado = respuesta?.data ?? respuesta;
        const externalId = texto(creado?.id ?? creado?.productId ?? creado?.skus?.[0]?.productId);
        this.logger.log(`Intercorp: producto ${product.sku} enviado (UPC ${datos.upc}, id ${externalId || 'sin id'}). Respuesta: ${JSON.stringify(respuesta).slice(0, 300)}`);

        // El UPC queda como EAN del producto: así las ventas y la importación lo reconocen.
        if (!ean) {
            product.aiAttributes = { ...((product.aiAttributes as any) ?? {}), ean: datos.upc } as any;
            await this.products.save(product);
        }
        let enlace = await this.links.findOne({ where: { product: { id: product.id }, connection: { id: connection.id }, marketplace: 'intercorp' } });
        if (!enlace) enlace = this.links.create({ marketplace: 'intercorp', product: { id: product.id } as any, connection: { id: connection.id } as any });
        enlace.externalId = externalId;
        enlace.variationId = null;
        enlace.syncStatus = 'pending';
        enlace.lastStockSynced = datos.stock;
        enlace.lastPriceSynced = datos.precio as any;
        enlace.lastError = null as any;
        enlace.lastSyncedAt = new Date();
        await this.links.save(enlace);
        return { enviado: true, upc: datos.upc, externalId: externalId || null, fotos: subidas.length, mensaje: 'Intercorp recibió el producto: queda en revisión antes de mostrarse en sus tiendas.' };
    }
}
