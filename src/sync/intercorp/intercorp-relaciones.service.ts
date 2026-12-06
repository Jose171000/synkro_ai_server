import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as ExcelJS from 'exceljs';
import { Product } from '../../products/entities/product.entity';
import { ListingLink } from '../entities/listing-link.entity';
import { SyncScope, SyncService } from '../sync.service';
import { EcommerceSyncService } from '../channels/ecommerce-sync.service';
import { IntercorpApiService } from './intercorp-api.service';
import { leerPrimeraHoja } from '../../common/excel/excel';
import {
    COLUMNAS_DE_PLANTILLA, elegirSolas, indexar, ProductoDeCatalogo, ProductoDeIntercorp, relacionesDePlantilla, Sugerencia, sugerir,
} from './relaciones-intercorp';

export interface FilaDeRelacion {
    externalId: string;
    upc: string;
    titulo: string;
    imagen: string | null;
    precio: number | null;
    stock: number;
    /** El producto de Synkro al que ya está enlazado en esta cuenta, si lo está. */
    enlazadoA: { sku: string; nombre: string } | null;
    sugerencias: Sugerencia[];
    /** SKU elegido de antemano: el enlace que ya tiene o la sugerencia segura. Nulo = por decidir. */
    elegido: string | null;
}

/**
 * Antes de importar de Intercorp, cada producto se relaciona con el de Synkro que le corresponde (por su SKU), para que el stock
 * se sincronice con los demás canales. Arma la lista con sugerencias, la plantilla Excel prellenada y lee la que se sube.
 */
/** El color guardado en los atributos del producto («Color», «color», «Color principal»…), si es un texto corto. */
function colorDeAtributos(atributos: Record<string, any>): string | null {
    for (const [clave, valor] of Object.entries(atributos ?? {})) {
        if (/colou?r/i.test(clave) && typeof valor === 'string' && valor.trim() && valor.length <= 40) return valor.trim();
    }
    return null;
}

@Injectable()
export class IntercorpRelacionesService {
    constructor(
        private readonly sync: SyncService,
        private readonly ecommerce: EcommerceSyncService,
        private readonly api: IntercorpApiService,
        @InjectRepository(Product) private readonly products: Repository<Product>,
        @InjectRepository(ListingLink) private readonly links: Repository<ListingLink>,
    ) {}

    private async catalogo(scope: SyncScope): Promise<ProductoDeCatalogo[]> {
        const productos = await this.products.createQueryBuilder('p')
            // Las fotos son otra tabla: se unen (pedir 'p.images' como columna hace fallar la consulta).
            .select(['p.id', 'p.sku', 'p.name', 'p.variantValues', 'p.price', 'p.aiAttributes'])
            .leftJoin('p.images', 'img')
            .addSelect(['img.id', 'img.url'])
            .where('(p."storeId" = :storeId OR (p."storeId" IS NULL AND p."ownerId" = :userId))', { storeId: scope.storeId, userId: scope.userId })
            .andWhere("COALESCE(p.sku, '') <> ''")
            .getMany();
        return productos.map((p) => {
            const a = (p.aiAttributes as any) ?? {};
            return {
                id: p.id,
                sku: p.sku,
                name: p.name ?? '',
                variantValues: p.variantValues,
                price: p.price != null ? Number(p.price) : null,
                imageUrl: p.images?.[0]?.url ?? null,
                ean: a.ean != null ? String(a.ean) : null,
                gtin: a.gtin != null ? String(a.gtin) : null,
                color: colorDeAtributos(a),
            };
        });
    }

    /** Los productos de la cuenta de Intercorp, cada uno con su enlace actual y las sugerencias de Synkro. */
    async relaciones(scope: SyncScope, connectionId?: string): Promise<{ filas: FilaDeRelacion[]; sinUpc: number }> {
        const connection = await this.sync.resolveConnection(scope.storeId, 'intercorp', connectionId);
        const lectura = await this.api.listListings(this.ecommerce.authOf(connection));
        const [catalogo, enlaces] = await Promise.all([
            this.catalogo(scope),
            this.links.find({ where: { marketplace: 'intercorp', connection: { id: connection.id } }, relations: { product: true } }),
        ]);
        const enlacePorId = new Map(enlaces.filter((e) => e.product).map((e) => [String(e.externalId), e.product]));
        const indice = indexar(catalogo);

        // Un producto de Synkro ya enlazado a OTRO producto de Intercorp no se sugiere de nuevo.
        const yaUsados = new Map(enlaces.filter((e) => e.product).map((e) => [e.product.id, String(e.externalId)]));
        const sugerencias = new Map<string, Sugerencia[]>();
        const origenes: ProductoDeIntercorp[] = [];
        for (const fila of lectura.rows) {
            const origen = { externalId: fila.externalId, upc: fila.upc ?? fila.sku, title: fila.title, price: fila.salePrice ?? fila.regularPrice };
            origenes.push(origen);
            const excluir = new Set([...yaUsados].filter(([, ext]) => ext !== fila.externalId).map(([id]) => id));
            sugerencias.set(fila.externalId, sugerir(origen, indice, excluir));
        }
        const pendientes = new Map([...sugerencias].filter(([id]) => !enlacePorId.has(id)));
        const solas = elegirSolas(pendientes);

        const filas = lectura.rows.map((fila): FilaDeRelacion => {
            const enlazado = enlacePorId.get(fila.externalId);
            return {
                externalId: fila.externalId,
                upc: fila.upc ?? fila.sku,
                titulo: fila.title,
                imagen: fila.imageUrl,
                precio: fila.salePrice ?? fila.regularPrice,
                stock: fila.stock,
                enlazadoA: enlazado ? { sku: enlazado.sku, nombre: enlazado.name } : null,
                sugerencias: sugerencias.get(fila.externalId) ?? [],
                elegido: enlazado?.sku ?? solas.get(fila.externalId) ?? null,
            };
        });
        return { filas, sinUpc: lectura.sinSku };
    }

    /** Plantilla Excel con los productos de Intercorp y la sugerencia de cada uno ya puesta, para revisarla y subirla. */
    async plantilla(scope: SyncScope, connectionId?: string): Promise<Buffer> {
        const { filas } = await this.relaciones(scope, connectionId);
        const libro = new ExcelJS.Workbook();
        libro.created = new Date();
        const hoja = libro.addWorksheet('Relaciones');
        const anchos: Record<string, number> = { upc: 16, producto_intercorp: 50, id_intercorp: 16, precio_intercorp: 14, sku_synkro: 22, producto_synkro_sugerido: 50, accion: 14 };
        hoja.columns = COLUMNAS_DE_PLANTILLA.map((c) => ({ header: c, key: c, width: anchos[c] }));
        hoja.getRow(1).font = { bold: true };
        hoja.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFCCB34' } };
        hoja.views = [{ state: 'frozen', ySplit: 1 }];
        for (const f of filas) {
            const sugerida = f.sugerencias.find((s) => s.sku === f.elegido) ?? f.sugerencias[0];
            hoja.addRow({
                upc: f.upc,
                producto_intercorp: f.titulo,
                id_intercorp: f.externalId,
                precio_intercorp: f.precio,
                sku_synkro: f.elegido ?? '',
                producto_synkro_sugerido: sugerida ? `${sugerida.sku} · ${sugerida.nombre}` : f.enlazadoA ? `${f.enlazadoA.sku} · ${f.enlazadoA.nombre}` : '',
                accion: f.elegido ? 'Enlazar' : '',
            });
        }
        // Las columnas de Intercorp se leen pero no se editan: las de la derecha son las que llena la persona.
        const letra = (c: string) => hoja.getColumn(c).letter;
        for (let n = 2; n <= filas.length + 1; n++) {
            for (const c of ['upc', 'producto_intercorp', 'id_intercorp', 'precio_intercorp', 'producto_synkro_sugerido']) {
                hoja.getCell(`${letra(c)}${n}`).font = { color: { argb: 'FF6B7280' } };
            }
            hoja.getCell(`${letra('upc')}${n}`).numFmt = '@';
            hoja.getCell(`${letra('id_intercorp')}${n}`).numFmt = '@';
            hoja.getCell(`${letra('accion')}${n}`).dataValidation = {
                type: 'list', allowBlank: true, formulae: ['"Enlazar,Crear nuevo,No importar"'],
                showErrorMessage: true, errorTitle: 'Acción', error: 'Usa Enlazar, Crear nuevo o No importar.',
            };
        }
        const ayuda = libro.addWorksheet('Cómo llenarla');
        ayuda.getColumn(1).width = 110;
        [
            'Cada fila es un producto de tu cuenta de Intercorp. Intercorp no tiene SKU: solo el UPC.',
            'sku_synkro: el SKU del producto de Synkro que es el mismo. Así su stock se sincroniza con tus demás canales.',
            'accion: Enlazar (con el SKU de sku_synkro), Crear nuevo (no existe en Synkro: se crea con el SKU de sku_synkro o, si lo dejas vacío, con el UPC) o No importar.',
            'Si escribes un SKU y dejas la acción vacía, se entiende Enlazar. Las filas sin SKU ni acción quedan por decidir en la pantalla.',
            'Synkro ya puso la sugerencia cuando estaba segura. Revisa las demás y sube la plantilla en la misma ventana de «Importar desde Intercorp».',
        ].forEach((t, i) => { ayuda.getCell(`A${i + 1}`).value = t; });
        return Buffer.from(await libro.xlsx.writeBuffer());
    }

    /** Lee la plantilla subida y devuelve las relaciones que trae (no importa nada todavía). */
    async leerPlantilla(scope: SyncScope, buffer: Buffer, connectionId?: string) {
        let filasExcel: Record<string, any>[];
        try { filasExcel = await leerPrimeraHoja(buffer); }
        catch { throw new BadRequestException('No se pudo leer el archivo. Sube la plantilla en formato .xlsx.'); }
        const connection = await this.sync.resolveConnection(scope.storeId, 'intercorp', connectionId);
        const lectura = await this.api.listListings(this.ecommerce.authOf(connection));
        const productos = lectura.rows.map((f) => ({ externalId: f.externalId, upc: f.upc ?? f.sku, title: f.title }));
        const { relaciones, errores } = relacionesDePlantilla(filasExcel, productos);

        // Los SKU para enlazar tienen que existir en la tienda.
        const skus = [...new Set(relaciones.filter((r) => r.accion === 'enlazar' && r.sku).map((r) => r.sku!))];
        const existentes = await this.skusExistentes(scope, skus);
        const validas = relaciones.filter((r) => {
            if (r.accion !== 'enlazar' || existentes.has(r.sku!)) return true;
            const p = productos.find((x) => x.externalId === r.externalId);
            errores.push(`UPC ${p?.upc ?? r.externalId}: el SKU «${r.sku}» no existe en esta tienda.`);
            return false;
        });
        return { relaciones: validas, errores };
    }

    async skusExistentes(scope: SyncScope, skus: string[]): Promise<Set<string>> {
        if (!skus.length) return new Set();
        const encontrados = await this.products.createQueryBuilder('p')
            .select(['p.id', 'p.sku'])
            .where('(p."storeId" = :storeId OR (p."storeId" IS NULL AND p."ownerId" = :userId))', { storeId: scope.storeId, userId: scope.userId })
            .andWhere('p.sku IN (:...skus)', { skus })
            .getMany();
        return new Set(encontrados.map((p) => p.sku));
    }
}
