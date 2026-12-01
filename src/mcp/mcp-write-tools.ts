import { BadRequestException, HttpException } from '@nestjs/common';
import { z } from 'zod';
import type { AccesoMcp } from './api-keys.service';
import { calcularDescuento } from '../sync/descuento-general';
import { descargarImagenes } from './imagenes-seguras';
import type { HerramientaMcp, ServiciosMcp } from './mcp-tools';

/**
 * Herramientas que CAMBIAN datos. Solo en el MCP de tienda (el de plataforma es de lectura), solo con claves que lleven el
 * permiso, y ninguna envía nada a un canal de venta por sí sola: crean productos, editan los que no están vinculados a ningún
 * canal, y los cambios de precio, stock y descuento de lo publicado quedan pendientes de que una persona los apruebe. Pausar y
 * reanudar publicaciones actúa al momento (es reversible); publicar y quitar de un canal no se hacen desde aquí.
 */
export interface HerramientaDeEscritura extends HerramientaMcp {
    escribe: true;
    unaSolaVez?: boolean;
    usaIa?: boolean;
    /** Lo que queda en el registro de cambios. */
    resumen(args: any): Record<string, unknown>;
}

export const MAX_FOTOS_POR_PRODUCTO = 8;
export const MAX_FOTOS_POR_LLAMADA = 30;
export const MAX_VARIANTES_POR_LLAMADA = 50;
export const MAX_CAMBIOS_DE_INVENTARIO = 20;
export const MAX_PRODUCTOS_A_PAUSAR = 20;
export const MAX_PRODUCTOS_EN_VISTA_PREVIA = 25;

const texto = (max: number) => z.string().trim().min(1).max(max);
const precio = z.number().min(0).max(10_000_000);
const stock = z.number().int().min(0).max(1_000_000);
const sku = z.string().trim().min(1).max(60);
const fotos = z.array(z.string().max(2000)).max(MAX_FOTOS_POR_PRODUCTO)
    .describe('Las direcciones que da ver_fotos_subidas, o enlaces https directos a fotos JPG (máx. 10 MB y 2000×2000 px). No sirven rutas del computador ni fotos pegadas en el chat: para esas usa crear_enlace_para_fotos.');
const canales = z.array(z.enum(['mercadolibre', 'falabella', 'ripley', 'woocommerce', 'shopify', 'amazon'])).max(6).optional()
    .describe('Canales a los que se piensa publicar (solo orienta el contenido; NO publica nada).');
const ejes = z.array(z.object({ name: texto(40), values: z.array(texto(60)).min(1).max(50) })).min(1).max(3)
    .describe('Los ejes de variación, p. ej. [{"name":"Color","values":["Rojo","Azul"]}].');
const variantes = z.array(z.object({
    values: z.record(z.string(), z.string()).describe('El valor de cada eje, p. ej. {"Color":"Rojo"}.'),
    sku: sku.optional(),
    price: precio.optional(),
    stock: stock.optional(),
    images: fotos.optional(),
})).min(1).max(MAX_VARIANTES_POR_LLAMADA);

const scope = (a: AccesoMcp) => ({ userId: a.userId, storeId: a.storeId });

/**
 * Las direcciones definitivas de las fotos: las que la persona subió con su enlace ya lo son; las demás se descargan y se
 * suben a la cuenta de fotos de la app.
 */
async function subirFotos({ upload, fotos }: ServiciosMcp, a: AccesoMcp, enlaces: string[]): Promise<string[]> {
    if (!enlaces.length) return [];
    if (enlaces.length > MAX_FOTOS_POR_LLAMADA) throw new BadRequestException(`Máximo ${MAX_FOTOS_POR_LLAMADA} fotos distintas por llamada.`);
    const propias = await fotos.yaSubidas(a.storeId, enlaces);
    const ajenas = enlaces.filter((u) => !propias.has(u));
    const nuevas = ajenas.length ? (await upload.uploadImages(await descargarImagenes(ajenas), 'products')).map((r) => r.secureUrl) : [];
    const porEnlace = new Map(ajenas.map((u, i) => [u, nuevas[i]]));
    return enlaces.map((u) => porEnlace.get(u) ?? u);
}

/** Las fotos que comparten varias variantes se suben una sola vez. */
async function subirFotosDeVariantes<T extends { images?: string[] }>(servicios: ServiciosMcp, a: AccesoMcp, lista: T[]) {
    const unicas = [...new Set(lista.flatMap((v) => v.images ?? []))];
    const subidas = await subirFotos(servicios, a, unicas);
    const nueva = new Map(unicas.map((u, i) => [u, subidas[i]]));
    return lista.map((v) => ({ ...v, images: (v.images ?? []).map((u) => nueva.get(u)!) }));
}

const vistaDeGrupo = (g: any) => ({
    id: g.id,
    name: g.name,
    parentSku: g.parentSku,
    axes: g.axes,
    variants: (g.variants ?? []).map((v: any) => ({ id: v.id, sku: v.sku, values: v.variantValues, price: v.price, stock: v.stock, fotos: v.images?.length ?? 0 })),
});

/**
 * Cambiar un producto que ya está en un canal llega allí, o lo deja distinto de lo que ven los compradores: desde el MCP no
 * se hace. Vale para el producto y para cualquiera de las variantes de su grupo.
 */
async function exigirSinPublicar({ products }: ServiciosMcp, a: AccesoMcp, id: string) {
    const estado = await products.estadoParaEditarSinPublicar(id, a.userId, a.storeId);
    if (estado.vinculado) {
        throw new BadRequestException('Este producto (o una de sus variantes) ya está vinculado a un canal de venta. Desde el asistente solo se editan productos sin publicar: hazlo en la app.');
    }
    return estado;
}

/**
 * El precio y el stock de UN producto. Publicado: queda como solicitud pendiente, siempre, aunque la tienda no use el modo
 * revisión. Sin ningún vínculo con canales: se guarda. En cualquier otra situación (publicándose, con error, en otra tienda)
 * no se toca.
 */
export async function cambiarInventario(servicios: ServiciosMcp, a: AccesoMcp, cambio: { id: string; price?: number; stock?: number }) {
    const p = await servicios.products.estadoParaCambiarInventario(cambio.id, a.userId, a.storeId);
    const base = { id: cambio.id, sku: p.sku, name: p.name, antes: { price: p.price, stock: p.stock } };
    const dto = {
        ...(cambio.price !== undefined && cambio.price !== p.price ? { price: cambio.price } : {}),
        ...(cambio.stock !== undefined && cambio.stock !== p.stock ? { stock: cambio.stock } : {}),
    };
    if (!Object.keys(dto).length) return { ...base, resultado: 'sin cambios', detalle: 'Ya tiene esos valores.' };

    const activos = p.vinculos.filter((v) => v.deLaTienda && ['published', 'paused'].includes(v.estado));
    if (!activos.length && p.vinculos.some((v) => v.estado !== 'removed')) {
        return { ...base, resultado: 'no se hizo', detalle: 'Se está publicando, tiene un error en un canal o está en otra tienda: revísalo y cámbialo en la app.' };
    }

    const r: any = await servicios.sync.updateInventory(scope(a), cambio.id, dto, { siempreRevision: true });
    if (!activos.length) return { ...base, resultado: 'aplicado', pedido: dto, detalle: 'No está en ningún canal: quedó guardado.' };

    const conPrecioPropio = dto.price !== undefined ? activos.filter((v) => v.precioPropio !== null) : [];
    return {
        ...base,
        resultado: 'pendiente de aprobación',
        pedido: dto,
        solicitudes: r.pending ?? 0,
        canales: [...new Set(activos.map((v) => v.marketplace))],
        detalle: 'Todavía NO cambió nada: una persona debe aprobarlo en Marketplaces → Revisión.',
        ...(conPrecioPropio.length ? { aviso: `Tienen precio propio y no tomarán el nuevo: ${conPrecioPropio.map((v) => `${v.marketplace} (${v.precioPropio})`).join(', ')}.` } : {}),
    };
}

/** Uno por uno: el que falle no frena a los demás y se dice cuál fue. */
async function unoPorUno<T extends { id: string }>(cambios: T[], hacer: (c: T) => Promise<any>): Promise<any[]> {
    if (new Set(cambios.map((c) => c.id)).size !== cambios.length) throw new BadRequestException('Hay un producto repetido en la lista.');
    const resultados: any[] = [];
    for (const cambio of cambios) {
        try {
            resultados.push(await hacer(cambio));
        } catch (error: any) {
            if (!(error instanceof HttpException)) throw error;
            resultados.push({ id: cambio.id, resultado: 'no se hizo', detalle: error.message });
        }
    }
    return resultados;
}

/** Los canales a los que Synkro sabe mandar un descuento. */
const CANALES_CON_DESCUENTO = ['falabella', 'mercadolibre', 'woocommerce', 'ripley'];

export type CambioDeDescuento = { id: string; precioConDescuento?: number; porcentaje?: number; quitar?: boolean; desde?: string; hasta?: string };

/**
 * El descuento de UN producto, con las mismas reglas que precio y stock: publicado queda pendiente siempre; sin vínculos se
 * guarda; en cualquier otra situación no se toca.
 */
export async function cambiarDescuento(servicios: ServiciosMcp, a: AccesoMcp, cambio: CambioDeDescuento) {
    const p = await servicios.products.estadoParaCambiarInventario(cambio.id, a.userId, a.storeId);
    const base = { id: cambio.id, sku: p.sku, name: p.name, antes: { price: p.price, salePrice: p.salePrice } };

    const activos = p.vinculos.filter((v) => v.deLaTienda && ['published', 'paused'].includes(v.estado));
    if (!activos.length && p.vinculos.some((v) => v.estado !== 'removed')) {
        return { ...base, resultado: 'no se hizo', detalle: 'Se está publicando, tiene un error en un canal o está en otra tienda: revísalo y cámbialo en la app.' };
    }
    if (activos.length && !activos.some((v) => CANALES_CON_DESCUENTO.includes(v.marketplace))) {
        return { ...base, resultado: 'no se hizo', detalle: 'Está publicado solo en canales a los que Synkro no puede mandar descuentos.' };
    }
    if (cambio.quitar && !activos.length && p.salePrice === null) return { ...base, resultado: 'sin cambios', detalle: 'No tiene descuento.' };

    let nuevo: ReturnType<typeof calcularDescuento> | null = null;
    if (!cambio.quitar) {
        try {
            nuevo = calcularDescuento(Number(p.price), cambio.porcentaje !== undefined
                ? { modo: 'porcentaje', valor: cambio.porcentaje, desde: cambio.desde, hasta: cambio.hasta }
                : { modo: 'precio', valor: cambio.precioConDescuento!, desde: cambio.desde, hasta: cambio.hasta });
        } catch (error: any) {
            throw new BadRequestException(error.message);
        }
    }
    const pedido = nuevo ? { salePrice: nuevo.salePrice, porcentaje: nuevo.porcentaje, desde: nuevo.desde, hasta: nuevo.hasta } : { quitar: true };
    const r: any = await servicios.sync.setPromo(
        scope(a),
        cambio.id,
        { salePrice: nuevo?.salePrice ?? null, saleStartDate: nuevo?.desde ?? null, saleEndDate: nuevo?.hasta ?? null },
        { siempreRevision: true },
    );
    if (!activos.length) return { ...base, resultado: 'aplicado', pedido, detalle: 'No está en ningún canal: quedó guardado.' };

    // Ripley puede no admitirlo (envío no habilitado, precio de lista menor): si no se creó ninguna solicitud, se dice por qué.
    if (!r.pending) return { ...base, resultado: 'no se hizo', pedido, detalle: r.message };

    const canales = [...new Set(activos.map((v) => v.marketplace))];
    const avisos: string[] = [];
    const conPrecioPropio = nuevo ? activos.filter((v) => v.precioPropio !== null) : [];
    if (conPrecioPropio.length) avisos.push(`Tienen precio propio, revisa que el descuento tenga sentido allí: ${conPrecioPropio.map((v) => `${v.marketplace} (${v.precioPropio})`).join(', ')}.`);
    if (nuevo && canales.includes('mercadolibre') && (nuevo.porcentaje < 5 || nuevo.porcentaje > 80)) avisos.push('Mercado Libre solo admite descuentos entre 5 % y 80 %.');
    if (cambio.quitar && canales.includes('falabella')) avisos.push('Falabella no deja quitar un descuento desde Synkro: hay que quitarlo también en su Seller Center.');
    return {
        ...base,
        resultado: 'pendiente de aprobación',
        pedido,
        solicitudes: r.pending,
        canales,
        detalle: 'Todavía NO cambió nada: una persona debe aprobarlo en Marketplaces → Revisión.',
        // El mensaje de la app trae, además, lo que algún canal no aceptó.
        nota: r.message,
        ...(avisos.length ? { aviso: avisos.join(' ') } : {}),
    };
}

export type AccionDePausa = 'pause' | 'resume';

/** Pausar o reanudar UN producto. Solo toca las publicaciones de esta tienda que admiten la acción; lo demás se dice. */
export async function pausarOReanudar(servicios: ServiciosMcp, a: AccesoMcp, accion: AccionDePausa, p: { id: string; canal?: string; todasLasVariantes?: boolean }) {
    const info = await servicios.products.estadoParaCambiarInventario(p.id, a.userId, a.storeId);
    const base = { id: p.id, sku: info.sku, name: info.name };
    const r = await servicios.canales.ejecutarPorCanal(scope(a), p.id, accion, { marketplace: p.canal, grupo: p.todasLasVariantes });
    // Una fila por canal y cuenta (un grupo con muchas variantes no llena la respuesta).
    const porCuenta = new Map<string, { canal: string; cuenta: string | null; hechas: number; fallos: number; mensaje?: string }>();
    for (const x of r.results) {
        const clave = `${x.marketplace}|${x.account ?? ''}`;
        const fila = porCuenta.get(clave) ?? { canal: x.marketplace, cuenta: x.account, hechas: 0, fallos: 0 };
        if (x.ok) fila.hechas++;
        else { fila.fallos++; fila.mensaje ??= x.message; }
        porCuenta.set(clave, fila);
    }
    const bien = r.results.filter((x) => x.ok).length;
    return {
        ...base,
        resultado: bien === r.results.length ? 'hecho' : bien ? 'parcial' : 'no se hizo',
        detalle: r.message,
        canales: [...porCuenta.values()],
    };
}

const entradaDePausa = {
    ids: z.array(z.string().uuid()).min(1).max(MAX_PRODUCTOS_A_PAUSAR).describe('Los ids de los productos o variantes.'),
    canal: z.enum(['mercadolibre', 'falabella', 'ripley', 'woocommerce']).optional().describe('Solo este canal. Sin él, todos donde esté.'),
    todasLasVariantes: z.boolean().optional().describe('true para actuar sobre todas las variantes del producto de cada id.'),
};

const herramientaDePausa = (accion: AccionDePausa): HerramientaDeEscritura => ({
    name: accion === 'pause' ? 'pausar_publicaciones' : 'reanudar_publicaciones',
    title: accion === 'pause' ? 'Pausar publicaciones' : 'Reanudar publicaciones',
    description: accion === 'pause'
        ? 'Saca de la venta, AL MOMENTO, los productos indicados en uno o en todos sus canales (hasta 20 por llamada). Es reversible con reanudar_publicaciones, pero se dejan de vender. Antes de llamar, di a la persona qué productos y canales vas a pausar y espera su confirmación. En Falabella y Ripley pausar deja el stock en 0; en Mercado Libre pausa la publicación; en WooCommerce la oculta.'
        : 'Vuelve a poner a la venta, AL MOMENTO, productos que estaban pausados (hasta 20 por llamada). Confirma con la persona qué productos y canales antes de llamar.',
    permiso: 'canales.publicar',
    escribe: true,
    input: entradaDePausa,
    resumen: (x) => ({ accion, productos: x.ids.length, ids: x.ids, canal: x.canal, todasLasVariantes: x.todasLasVariantes === true }),
    async ejecutar(servicios, a, args) {
        const ids: string[] = args.ids;
        return { resultados: await unoPorUno(ids.map((id) => ({ id })), (c) => pausarOReanudar(servicios, a, accion, { id: c.id, canal: args.canal, todasLasVariantes: args.todasLasVariantes })) };
    },
});

/**
 * Pedir que se publiquen productos en UNA cuenta. No publica: deja una solicitud en Revisión que una persona aprueba en la app.
 * Solo se pide lo que la vista previa dice «listo»; lo demás se cuenta con su motivo.
 */
async function pedirPublicacion(servicios: ServiciosMcp, a: AccesoMcp, args: { ids: string[]; canal: string; cuenta?: string }) {
    const v = await servicios.publicacion.vista(scope(a), args.ids);
    const nombre = (c: { cuenta: string }) => (c.cuenta ?? '').trim().toLowerCase();
    const candidatas = v.cuentas.filter((c) => c.marketplace === args.canal && (!args.cuenta || nombre(c) === args.cuenta.trim().toLowerCase()));
    if (!candidatas.length) throw new BadRequestException(args.cuenta ? `No hay una cuenta de ${args.canal} llamada «${args.cuenta}».` : `La tienda no tiene una cuenta de ${args.canal} conectada.`);
    if (candidatas.length > 1) throw new BadRequestException(`Hay varias cuentas de ${args.canal}: indica cuál en «cuenta» (${candidatas.map((c) => c.cuenta || 'sin nombre').join(', ')}).`);
    const cuenta = candidatas[0];
    if (!cuenta.soportada) throw new BadRequestException(`${cuenta.canal}: ${cuenta.motivoNoDisponible}`);

    const resultados: any[] = [];
    for (const fila of v.productos) {
        const r = fila.cuentas[cuenta.id];
        const base = { id: fila.productId, nombre: fila.etiqueta, variantes: fila.variantes };
        if (!r || r.estado === 'nada') { resultados.push({ ...base, resultado: 'no se hizo', detalle: r?.enProceso ? 'Ya se está publicando en esa cuenta.' : 'Ya está publicado en esa cuenta.' }); continue; }
        if (r.estado === 'incompleto') { resultados.push({ ...base, resultado: 'no se hizo', detalle: 'Le falta algo para publicarse.', falta: r.incompletas.slice(0, 5).map((i) => `${i.sku}: ${i.motivos.join(', ')}`) }); continue; }
        await servicios.changes.createPublishRequest(scope(a), fila.productId, { marketplace: cuenta.marketplace, connectionId: cuenta.id });
        resultados.push({ ...base, resultado: 'pedida', detalle: 'Todavía NO se publicó: una persona debe aprobarla en Marketplaces → Revisión.' });
    }
    return { canal: cuenta.canal, cuenta: cuenta.cuenta, resultados };
}

/** Consultar sin cambiar nada qué falta para publicar. Exige el mismo permiso que la app. */
export const HERRAMIENTAS_DE_CANALES: HerramientaMcp[] = [
    {
        name: 'vista_previa_de_publicacion',
        title: 'Vista previa de publicación',
        description: 'Dice, por cada cuenta de canal conectada, qué productos ya están publicados o en proceso, cuáles están listos para publicarse y cuáles no (y por qué: sin precio, sin fotos, sin categoría). NO publica nada: desde el asistente no se puede publicar, eso se hace en la app. Un grupo de variantes cuenta como un producto.',
        permiso: 'canales.publicar',
        input: { ids: z.array(z.string().uuid()).min(1).max(MAX_PRODUCTOS_EN_VISTA_PREVIA).describe('Los ids de los productos (o de una de sus variantes).') },
        async ejecutar({ publicacion }, a, args) {
            const v = await publicacion.vista({ userId: a.userId, storeId: a.storeId }, args.ids);
            const cuentas = new Map(v.cuentas.map((c) => [c.id, c]));
            return {
                cuentas: v.cuentas.map((c) => ({ canal: c.canal, cuenta: c.cuenta, disponible: c.soportada, motivoNoDisponible: c.motivoNoDisponible, listos: c.listos, faltan: c.faltan })),
                productos: v.productos.map((f) => ({
                    id: f.productId,
                    nombre: f.etiqueta,
                    variantes: f.variantes,
                    cuentas: Object.entries(f.cuentas).map(([id, r]) => ({
                        canal: cuentas.get(id)?.canal,
                        cuenta: cuentas.get(id)?.cuenta,
                        estado: r.estado === 'nada' ? 'ya publicado' : r.estado === 'listo' ? 'listo para publicar' : 'incompleto',
                        enProceso: r.enProceso,
                        falta: r.incompletas.slice(0, 5).map((i) => `${i.sku}: ${i.motivos.join(', ')}`),
                    })),
                })),
                maximo: v.maximo,
            };
        },
    },
];

/** Consultar lo subido con un enlace. No cambia nada, pero solo sirve a quien puede crear productos. */
export const HERRAMIENTAS_DE_FOTOS: HerramientaMcp[] = [
    {
        name: 'ver_fotos_subidas',
        title: 'Ver las fotos subidas',
        description: 'Las fotos que la persona subió con un enlace de crear_enlace_para_fotos. Usa sus direcciones en images. Si hay varias variantes y los nombres de archivo no dejan claro cuál es cuál, pregúntalo.',
        permiso: 'productos.editar',
        input: { subidaId: z.string().uuid() },
        async ejecutar({ fotos }, a, args) {
            const lista = await fotos.fotosDe(a.storeId, args.subidaId);
            return lista.length ? { fotos: lista } : { fotos: [], nota: 'Todavía no se ha subido nada con ese enlace.' };
        },
    },
];

export const HERRAMIENTAS_DE_ESCRITURA: HerramientaDeEscritura[] = [
    {
        name: 'cambiar_precio_y_stock',
        title: 'Cambiar precio y stock',
        description: 'Cambia precio y/o stock de hasta 20 productos o variantes. Lo publicado queda PENDIENTE de aprobación en la app (no llega al canal hasta que una persona lo apruebe); lo que no está en ningún canal se guarda de inmediato. Confirma los valores exactos con la persona antes de llamar y cuéntale qué quedó pendiente.',
        permiso: 'inventario.editar',
        escribe: true,
        input: {
            cambios: z.array(z.object({
                id: z.string().uuid().describe('El id del producto o de la variante.'),
                price: z.number().positive().max(10_000_000).optional(),
                stock: stock.optional(),
            })).min(1).max(MAX_CAMBIOS_DE_INVENTARIO),
        },
        resumen: (x) => ({ productos: x.cambios.length, cambios: x.cambios.map((c: any) => ({ id: c.id, price: c.price, stock: c.stock })) }),
        async ejecutar(servicios, a, args) {
            const cambios: { id: string; price?: number; stock?: number }[] = args.cambios;
            if (cambios.some((c) => c.price === undefined && c.stock === undefined)) throw new BadRequestException('Cada cambio necesita price o stock.');
            return { resultados: await unoPorUno(cambios, (c) => cambiarInventario(servicios, a, c)) };
        },
    },
    {
        name: 'cambiar_descuento',
        title: 'Poner o quitar descuentos',
        description: 'Pone o quita el precio con descuento de hasta 20 productos o variantes. Cada cambio lleva UNA de estas: precioConDescuento, porcentaje o quitar; al ponerlo, la fecha de fin (hasta) es obligatoria. Lo publicado queda PENDIENTE de aprobación en la app; lo que no está en ningún canal se guarda de inmediato. No inventes el precio ni las fechas: confírmalos con la persona antes de llamar.',
        permiso: 'inventario.editar',
        escribe: true,
        input: {
            cambios: z.array(z.object({
                id: z.string().uuid().describe('El id del producto o de la variante.'),
                precioConDescuento: z.number().positive().max(10_000_000).optional(),
                porcentaje: z.number().positive().lt(100).optional().describe('Porcentaje a rebajar sobre el precio regular.'),
                quitar: z.boolean().optional(),
                desde: z.string().max(10).optional().describe('AAAA-MM-DD. Sin ella empieza hoy.'),
                hasta: z.string().max(10).optional().describe('AAAA-MM-DD. Obligatoria al poner un descuento.'),
            })).min(1).max(MAX_CAMBIOS_DE_INVENTARIO),
        },
        resumen: (x) => ({ productos: x.cambios.length, cambios: x.cambios }),
        async ejecutar(servicios, a, args) {
            const cambios: CambioDeDescuento[] = args.cambios;
            if (cambios.some((c) => [c.precioConDescuento !== undefined, c.porcentaje !== undefined, c.quitar === true].filter(Boolean).length !== 1)) {
                throw new BadRequestException('Cada cambio necesita exactamente una de: precioConDescuento, porcentaje o quitar.');
            }
            return { resultados: await unoPorUno(cambios, (c) => cambiarDescuento(servicios, a, c)) };
        },
    },
    herramientaDePausa('pause'),
    herramientaDePausa('resume'),
    {
        name: 'pedir_publicacion',
        title: 'Pedir publicar productos',
        description: 'NO publica nada: deja una solicitud en Marketplaces → Revisión para que una PERSONA la apruebe en la app (hasta 20 productos, en UNA cuenta de canal). Solo se piden los que vista_previa_de_publicacion marca como listos. Antes de llamar, di a la persona qué productos y en qué canal y cuenta, y espera su confirmación; después recuérdale que debe aprobarlo en la app.',
        permiso: 'canales.publicar',
        escribe: true,
        input: {
            ids: z.array(z.string().uuid()).min(1).max(MAX_PRODUCTOS_A_PAUSAR).describe('Los ids de los productos (o de una de sus variantes: se publica el grupo entero).'),
            canal: z.enum(['mercadolibre', 'falabella', 'ripley', 'woocommerce']),
            cuenta: z.string().trim().min(1).max(80).optional().describe('El nombre de la cuenta, si la tienda tiene varias de ese canal.'),
        },
        resumen: (x) => ({ productos: x.ids.length, ids: x.ids, canal: x.canal, cuenta: x.cuenta }),
        async ejecutar(servicios, a, args) {
            return pedirPublicacion(servicios, a, args as any);
        },
    },
    {
        name: 'crear_enlace_para_fotos',
        title: 'Enlace para subir fotos',
        description: 'Crea un enlace de un solo uso (30 minutos) para que la persona suba fotos desde su celular o su PC. Úsalo antes de crear un producto cuando no tenga enlaces públicos de sus fotos. Muéstrale el enlace completo, tal cual.',
        permiso: 'productos.editar',
        escribe: true,
        input: {},
        resumen: () => ({}),
        async ejecutar({ fotos }, a) {
            return fotos.crearEnlace(a);
        },
    },
    {
        name: 'crear_producto',
        title: 'Crear un producto',
        description: 'Crea un producto simple en la tienda. NO lo publica en ningún canal. Antes de llamar, confirma con la persona el nombre, el precio y el stock: no los inventes.',
        permiso: 'productos.editar',
        escribe: true,
        unaSolaVez: true,
        input: {
            name: texto(255),
            description: texto(5000),
            images: fotos.min(1),
            price: precio.optional(),
            stock: stock.optional(),
            sku: sku.optional().describe('Sin SKU se genera uno con el formato de la tienda.'),
            category: texto(120).optional(),
            subCategory: texto(120).optional(),
            targetMarketplaces: canales,
        },
        resumen: (x) => ({ name: x.name, sku: x.sku }),
        async ejecutar(servicios, a, args) {
            const { products } = servicios;
            // Antes de subir fotos: un SKU repetido no debe dejar archivos sueltos.
            if (args.sku) await products.assertSkuLibre(args.sku, scope(a));
            const images = await subirFotos(servicios, a, args.images);
            const p: any = await products.create({ ...args, images }, a.userId, a.storeId);
            return { id: p.id, name: p.name, sku: p.sku, price: p.price != null ? Number(p.price) : null, stock: p.stock, fotos: images.length, publicado: false };
        },
    },
    {
        name: 'crear_producto_con_variantes',
        title: 'Crear un producto con variantes',
        description: 'Crea un producto con variantes (color, talla…) en la tienda. NO lo publica en ningún canal. Confirma con la persona los precios y el stock antes de llamar.',
        permiso: 'productos.editar',
        escribe: true,
        unaSolaVez: true,
        input: {
            name: texto(255),
            description: texto(5000),
            parentSku: sku.optional().describe('Código del grupo. Sin él se genera.'),
            category: texto(120).optional(),
            subCategory: texto(120).optional(),
            targetMarketplaces: canales,
            axes: ejes,
            variants: variantes,
        },
        resumen: (x) => ({ name: x.name, parentSku: x.parentSku, variantes: x.variants.length }),
        async ejecutar(servicios, a, args) {
            if (!args.variants.some((v: any) => v.images?.length)) throw new BadRequestException('Al menos una variante necesita una foto.');
            const conFotos = await subirFotosDeVariantes(servicios, a, args.variants as any[]);
            return vistaDeGrupo(await servicios.groups.crear({ ...args, variants: conFotos, generateWithAi: false }, scope(a)));
        },
    },
    {
        name: 'agregar_variantes',
        title: 'Agregar variantes',
        description: 'Agrega variantes a un producto que todavía no está en ningún canal. Si es simple se convierte en grupo: indica los ejes y qué variante es el producto actual (thisVariant).',
        permiso: 'productos.editar',
        escribe: true,
        unaSolaVez: true,
        input: {
            id: z.string().uuid().describe('El id del producto (o de una de sus variantes).'),
            axes: ejes.optional(),
            thisVariant: z.record(z.string(), z.string()).optional(),
            variants: variantes,
        },
        resumen: (x) => ({ id: x.id, variantes: x.variants.length }),
        async ejecutar(servicios, a, args) {
            await exigirSinPublicar(servicios, a, args.id);
            const conFotos = await subirFotosDeVariantes(servicios, a, args.variants as any[]);
            return vistaDeGrupo(await servicios.groups.agregarVariantes(args.id, { axes: args.axes, thisVariant: args.thisVariant, variants: conFotos }, scope(a)));
        },
    },
    {
        name: 'editar_producto',
        title: 'Editar la ficha de un producto',
        description: 'Cambia nombre, descripción o categoría de un producto que no está en ningún canal. No cambia precio, stock, SKU ni fotos.',
        permiso: 'productos.editar',
        escribe: true,
        input: {
            id: z.string().uuid(),
            name: texto(255).optional(),
            description: texto(5000).optional(),
            category: texto(120).optional(),
            subCategory: texto(120).optional(),
        },
        resumen: (x) => ({ id: x.id, campos: ['name', 'description', 'category', 'subCategory'].filter((k) => x[k] !== undefined) }),
        async ejecutar(servicios, a, args) {
            // Solo estos campos, pase lo que pase en la petición: precio, stock, SKU y fotos no se tocan desde aquí.
            const cambios = Object.fromEntries(['name', 'description', 'category', 'subCategory'].filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
            if (!Object.keys(cambios).length) throw new BadRequestException('No hay nada que cambiar.');
            await exigirSinPublicar(servicios, a, args.id);
            const p: any = await servicios.products.update(args.id, cambios, a.userId, a.storeId);
            return { id: p.id, name: p.name, sku: p.sku, category: p.category ?? null, subCategory: p.subCategory ?? null, guardado: Object.keys(cambios) };
        },
    },
    {
        name: 'generar_contenido_ia',
        title: 'Completar con IA',
        description: 'La IA completa SOLO lo que está vacío (título, descripción, ficha y atributos) de un producto que no está en ningún canal; un grupo de variantes se completa entero. Tarda cerca de un minuto y tiene un tope diario.',
        permiso: 'productos.editar',
        escribe: true,
        usaIa: true,
        input: { id: z.string().uuid().describe('El id del producto (o de una de sus variantes).') },
        resumen: (x) => ({ id: x.id }),
        async ejecutar(servicios, a, args) {
            const { name, groupId } = await exigirSinPublicar(servicios, a, args.id);
            if (groupId) {
                const r = await servicios.groups.regenerarContenido(groupId, { soloVacio: true }, scope(a));
                return { grupo: groupId, variantes: r.variantes, titulo: r.titulo, completado: r.llenado ?? [] };
            }
            const p: any = await servicios.products.generateAIContent(args.id, a.userId, { soloVacio: true }, a.storeId);
            return { name, titulo: p.aiTitle ?? null, completado: p.llenado ?? [] };
        },
    },
];
