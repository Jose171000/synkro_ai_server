import { BadRequestException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, Repository } from 'typeorm';
import { MailService } from '../mail/mail.service';
import { Product } from '../products/entities/product.entity';
import { Store } from '../stores/entities/store.entity';
import { StoreAssignment } from '../stores/entities/store-assignment.entity';
import { StoreMember } from '../stores/entities/store-member.entity';
import { Permiso, permisosEfectivos } from '../stores/permissions';
import { hoyEnLima } from '../sync/descuento-general';
import { AccionesDeProductos, Alcance } from './acciones-de-productos';
import { ResultadoDeItem, SelectorDeProductos, TareaIa } from './entities/tarea-ia.entity';
import { PedidoNoEntendido, PlanDeIa } from './plan-de-ia';
import { AccionDeIa, armarItem, ETIQUETA_DE_ACCION, FichaDeProducto, ItemDeVistaPrevia, LIMITES, resumenDeAlcance } from './vista-previa';

/** Cada acción exige el permiso que la app pide para ese cambio, además de poder aprobar cambios. */
export const PERMISO_DE_ACCION: Record<AccionDeIa, Permiso> = {
    precio: 'inventario.editar',
    descuento: 'inventario.editar',
    stock: 'inventario.editar',
    renombrar: 'productos.editar',
    contenido: 'productos.editar',
    apagar: 'canales.publicar',
    prender: 'canales.publicar',
};
export const MAXIMO_DE_PREPARACIONES_POR_HORA = 20;
export const SIN_PERMISO_DE_APLICAR = 'Para aplicar esta tarea hace falta poder aprobar cambios y editar lo que toca. Pide la aprobación a quien pueda.';

const nombreDe = (u?: { name?: string; lastName?: string } | null) => (u ? `${u.name ?? ''} ${u.lastName ?? ''}`.trim() : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class TareasIaService {
    private readonly logger = new Logger(TareasIaService.name);
    /** Las preparaciones de cada persona en la última hora: cada una es una llamada a la IA. */
    private readonly preparaciones = new Map<string, number[]>();

    constructor(
        @InjectRepository(TareaIa) private readonly tareas: Repository<TareaIa>,
        @InjectRepository(Product) private readonly productos: Repository<Product>,
        @InjectRepository(StoreMember) private readonly miembros: Repository<StoreMember>,
        @InjectRepository(StoreAssignment) private readonly asignaciones: Repository<StoreAssignment>,
        @InjectRepository(Store) private readonly stores: Repository<Store>,
        private readonly plan: PlanDeIa,
        private readonly acciones: AccionesDeProductos,
        @Optional() private readonly mail?: MailService,
    ) { }

    vista(t: TareaIa) {
        return {
            id: t.id,
            instruction: t.instruction,
            action: t.action,
            actionLabel: ETIQUETA_DE_ACCION[t.action],
            summary: t.summary,
            status: t.status,
            items: t.items,
            result: t.result,
            undoResult: t.undoResult,
            limits: { productosPorTarea: LIMITES.productosPorTarea, descuentoMaximo: LIMITES.descuentoMaximo },
            createdAt: t.createdAt,
            createdByName: nombreDe(t.createdBy),
            decidedByName: nombreDe(t.decidedBy),
            decidedAt: t.decidedAt,
            appliedAt: t.appliedAt,
            undoneAt: t.undoneAt,
        };
    }

    async listar(storeId: string) {
        const filas = await this.tareas.find({ where: { store: { id: storeId } }, relations: { createdBy: true, decidedBy: true }, order: { createdAt: 'DESC' }, take: 30 });
        const al_dia = await Promise.all(filas.map((t) => this.sincronizarContenido(t, storeId)));
        return al_dia.map((t) => this.vista(t));
    }

    private async tarea(storeId: string, id: string): Promise<TareaIa> {
        const t = UUID.test(id ?? '') ? await this.tareas.findOne({ where: { id, store: { id: storeId } }, relations: { createdBy: true, decidedBy: true } }) : null;
        if (!t) throw new NotFoundException('Tarea no encontrada.');
        return t;
    }

    /** Los productos de la tienda que el pedido nombra. Con más de los que caben en una tarea se pide acotar. */
    private async seleccionar(storeId: string, s: SelectorDeProductos): Promise<Product[]> {
        const qb = this.productos.createQueryBuilder('p').where('p."storeId" = :storeId', { storeId }).orderBy('p.name', 'ASC').take(LIMITES.productosPorTarea + 1);
        if (s.skus.length) qb.andWhere('LOWER(p.sku) IN (:...skus)', { skus: s.skus.map((x) => x.toLowerCase()) });
        const palabras = (s.texto ?? '').split(/\s+/).filter((x) => x.length >= 2).slice(0, 6);
        palabras.forEach((w, i) => qb.andWhere(`(p.name ILIKE :w${i} OR p.sku ILIKE :w${i} OR p.category ILIKE :w${i} OR p."subCategory" ILIKE :w${i})`, { [`w${i}`]: `%${w.replace(/[%_\\]/g, (m) => `\\${m}`)}%` }));
        if (s.categoria) qb.andWhere('(p.category ILIKE :cat OR p."subCategory" ILIKE :cat)', { cat: `%${s.categoria.replace(/[%_\\]/g, (m) => `\\${m}`)}%` });
        if (s.sinStock) qb.andWhere('p.stock <= 0');
        if (s.stockMaximo !== null) qb.andWhere('p.stock <= :maximo', { maximo: s.stockMaximo });
        return qb.getMany();
    }

    /**
     * Lo que la persona pide, traducido por la IA a una acción y a la lista exacta de productos, con lo que pasaría con cada uno.
     * No cambia nada: queda como propuesta hasta que alguien con permiso la aplique.
     */
    async preparar(userId: string, storeId: string, instruccion: string) {
        const texto = (instruccion ?? '').trim();
        if (texto.length < 5) throw new BadRequestException('Cuéntame qué quieres hacer con tus productos.');

        const hace = Date.now() - 3600 * 1000;
        const recientes = (this.preparaciones.get(userId) ?? []).filter((x) => x > hace);
        if (recientes.length >= MAXIMO_DE_PREPARACIONES_POR_HORA) throw new BadRequestException('Preparaste muchas tareas seguidas. Aplica o descarta las que tienes y vuelve a intentarlo en un rato.');
        this.preparaciones.set(userId, [...recientes, Date.now()]);

        let plan;
        try {
            plan = await this.plan.entender(texto, { userId, hoy: hoyEnLima() });
        } catch (e: any) {
            if (e instanceof PedidoNoEntendido) throw new BadRequestException(e.message);
            this.logger.error(`La IA no pudo entender la tarea: ${e?.message}`);
            throw new BadRequestException('No pude entender el pedido. Escríbelo con más detalle.');
        }

        const productos = await this.seleccionar(storeId, plan.selector);
        if (!productos.length) throw new BadRequestException('No encontré productos con eso en tu tienda. Prueba con el nombre o el SKU.');
        if (productos.length > LIMITES.productosPorTarea) throw new BadRequestException(`Son más de ${LIMITES.productosPorTarea} productos, que es el máximo por tarea. Acota el pedido (por categoría, nombre o SKU).`);

        if (plan.accion === 'contenido' && productos.length > LIMITES.productosContenido) {
            throw new BadRequestException(`Completar con IA admite hasta ${LIMITES.productosContenido} productos por tarea (cada uno tarda cerca de un minuto). Acota el pedido por nombre, categoría o SKU.`);
        }
        const alcance: Alcance = { userId, storeId };
        const items: ItemDeVistaPrevia[] = [];
        for (const p of productos) {
            let ficha: FichaDeProducto;
            try {
                ficha = await this.acciones.ficha(alcance, p.id);
            } catch (e: any) {
                if (!(e instanceof HttpException)) throw e;
                items.push({ productId: p.id, sku: p.sku, name: p.name, antes: '—', despues: '—', destino: 'no', motivo: e.message });
                continue;
            }
            items.push(armarItem(plan.accion, plan.parametros, ficha));
        }

        const guardada = await this.tareas.save(this.tareas.create({
            store: { id: storeId } as Store,
            createdBy: { id: userId } as any,
            decidedBy: null,
            instruction: texto,
            action: plan.accion,
            summary: resumenDeAlcance(plan.accion, items),
            params: plan.parametros,
            selector: plan.selector,
            items,
            status: 'propuesta',
            result: null,
            undoResult: null,
        }));
        return this.vista(await this.tarea(storeId, guardada.id));
    }

    private exigirPermisos(accion: AccionDeIa, permisos: readonly string[] | undefined) {
        if (!permisos?.includes(PERMISO_DE_ACCION[accion]) || !permisos.includes('cambios.aprobar')) throw new ForbiddenException(SIN_PERMISO_DE_APLICAR);
    }

    /** Lo que hace la tarea con un producto. Lo de los canales sigue las reglas del MCP: lo publicado queda por aprobar en Revisión. */
    private async ejecutar(t: TareaIa, item: ItemDeVistaPrevia, a: Alcance): Promise<ResultadoDeItem> {
        const base = { productId: item.productId, sku: item.sku };
        try {
            if (t.action === 'apagar' || t.action === 'prender') {
                const r: any = await this.acciones.pausarOReanudar(a, t.action === 'apagar' ? 'pause' : 'resume', item.productId);
                return { ...base, resultado: r.resultado, detalle: r.detalle };
            }
            if (t.action === 'renombrar') {
                const ficha = await this.acciones.ficha(a, item.productId);
                if (ficha.name !== item.antesNombre) return { ...base, resultado: 'no se hizo', detalle: 'El nombre cambió desde la vista previa: vuelve a preparar la tarea.' };
                const r = await this.acciones.renombrar(a, item.productId, item.nuevoNombre!);
                return { ...base, resultado: r.resultado, detalle: r.detalle };
            }
            // Entre la vista previa y ahora el precio pudo cambiar: no se aplica sobre números viejos.
            const f = await this.acciones.ficha(a, item.productId);
            if (t.action === 'stock') {
                if ((item.antesStock ?? null) !== f.stock) return { ...base, resultado: 'no se hizo', detalle: 'El stock cambió desde la vista previa: vuelve a preparar la tarea.' };
                const r: any = await this.acciones.inventario(a, { id: item.productId, stock: item.nuevoStock });
                return { ...base, resultado: r.resultado, detalle: r.detalle };
            }
            if ((item.antesPrecio ?? null) !== (f.price ?? null) || (t.action === 'descuento' && (item.antesDescuento ?? null) !== (f.salePrice ?? null))) {
                return { ...base, resultado: 'no se hizo', detalle: 'El precio cambió desde la vista previa: vuelve a preparar la tarea.' };
            }
            const r: any = t.action === 'precio'
                ? await this.acciones.inventario(a, { id: item.productId, price: item.nuevoPrecio })
                : await this.acciones.descuento(a, {
                    id: item.productId,
                    ...(t.params.quitar ? { quitar: true } : t.params.porcentaje !== undefined ? { porcentaje: t.params.porcentaje } : { precioConDescuento: t.params.precioConDescuento }),
                    ...(t.params.desde ? { desde: t.params.desde } : {}),
                    ...(t.params.hasta ? { hasta: t.params.hasta } : {}),
                });
            return { ...base, resultado: r.resultado, detalle: r.detalle };
        } catch (e: any) {
            if (e instanceof HttpException) return { ...base, resultado: 'no se hizo', detalle: e.message };
            this.logger.error(`La tarea ${t.id} falló con ${item.sku}: ${e?.message}`);
            return { ...base, resultado: 'no se hizo', detalle: 'Ocurrió un error inesperado con este producto.' };
        }
    }

    /**
     * Completar con IA no es inmediato: se lanza la tanda de IA de la tienda (la misma de «Regenerar con IA» en masa) y la tarea queda
     * «aplicando» mientras corre. Cada vez que se mira la lista se sigue su avance, y al terminar queda «aplicada».
     */
    private async aplicarContenido(t: TareaIa, a: Alcance, aplicables: ItemDeVistaPrevia[]): Promise<void> {
        const resultados: ResultadoDeItem[] = [];
        const ids: string[] = [];
        for (const item of aplicables) {
            const e = await this.acciones.sinPublicar(a, item.productId).catch(() => null);
            if (!e || e.vinculado) resultados.push({ productId: item.productId, sku: item.sku, resultado: 'no se hizo', detalle: 'Ya está vinculado a un canal de venta: complétalo en la app.' });
            else ids.push(item.productId);
        }
        if (!ids.length) {
            await this.tareas.update({ id: t.id }, { status: 'aplicada', result: resultados, appliedAt: new Date() });
            return;
        }
        try {
            const lote = await this.acciones.iniciarContenido(a, ids);
            await this.tareas.update({ id: t.id }, {
                params: { ...t.params, loteId: lote.id },
                result: [...resultados, ...lote.items.map((i) => ({ productId: i.productId, sku: i.sku, resultado: 'en curso', detalle: i.etiqueta }))],
            });
        } catch (e) {
            // No arrancó (por ejemplo, ya hay otra tanda de IA en esta tienda): la tarea queda como estaba y se dice por qué.
            await this.tareas.update({ id: t.id }, { status: t.status, decidedBy: null, decidedAt: null });
            throw e;
        }
    }

    /** Si la tarea de IA sigue corriendo, trae su avance; cuando termina, la deja «aplicada» con lo que pasó con cada producto. */
    private async sincronizarContenido(t: TareaIa, storeId: string): Promise<TareaIa> {
        if (t.action !== 'contenido' || t.status !== 'aplicando' || !t.decidedBy?.id) return t;
        const a: Alcance = { userId: t.decidedBy.id, storeId };
        const loteId = t.params?.loteId;
        // Sin tanda y con varios minutos de «aplicando»: el servidor se reinició antes de lanzarla.
        if (!loteId) {
            if (t.decidedAt && Date.now() - t.decidedAt.getTime() < 10 * 60_000) return t;
            const interrumpida = t.items.filter((i) => i.destino !== 'no').map((i) => ({ productId: i.productId, sku: i.sku, resultado: 'no se hizo', detalle: 'Se interrumpió antes de empezar. Vuelve a prepararla.' }));
            await this.tareas.update({ id: t.id, status: 'aplicando' }, { status: 'aplicada', result: interrumpida, appliedAt: new Date() });
            return { ...t, status: 'aplicada', result: interrumpida };
        }
        let estado;
        try {
            estado = await this.acciones.estadoDeContenido(a, loteId);
        } catch {
            return t;
        }
        const delLote: ResultadoDeItem[] = estado.items.map((i) => ({
            productId: i.productId,
            sku: i.sku,
            resultado: i.estado === 'listo' ? 'hecho' : i.estado === 'sin_cambios' ? 'sin cambios' : i.estado === 'error' ? 'no se hizo' : 'en curso',
            detalle: i.mensaje ?? (i.estado === 'listo' ? 'Completado.' : i.estado === 'sin_cambios' ? 'Ya estaba completo.' : i.etiqueta),
        }));
        const delLoteIds = new Set(delLote.map((x) => x.productId));
        const result = [...(t.result ?? []).filter((r) => !delLoteIds.has(r.productId)), ...delLote];
        const cambios: Partial<TareaIa> = estado.terminado ? { result, status: 'aplicada', appliedAt: new Date() } : { result };
        await this.tareas.update({ id: t.id, status: 'aplicando' }, cambios);
        return { ...t, ...cambios } as TareaIa;
    }

    /**
     * Aprobar y aplicar. Exige poder aprobar cambios y el permiso de lo que toca. Lo que no está en ningún canal se guarda; lo
     * publicado queda pendiente en Marketplaces → Revisión (una persona lo aprueba allí); pausar y reanudar actúan al momento.
     */
    async aplicar(userId: string, storeId: string, id: string, permisos: readonly string[] | undefined) {
        const t = await this.tarea(storeId, id);
        this.exigirPermisos(t.action, permisos);
        if (!['propuesta', 'por_aprobar'].includes(t.status)) throw new BadRequestException('Esta tarea ya se aplicó o se descartó.');
        const aplicables = t.items.filter((i) => i.destino !== 'no');
        if (!aplicables.length) throw new BadRequestException('No hay nada que aplicar: ningún producto cambiaría.');

        const desde = new Date(Date.now() - 24 * 3600 * 1000);
        if ((await this.tareas.count({ where: { store: { id: storeId }, status: In(['aplicando', 'aplicada', 'deshecha']), decidedAt: MoreThan(desde) } })) >= LIMITES.tareasAplicadasPorDia) {
            throw new BadRequestException(`Esta tienda ya aplicó ${LIMITES.tareasAplicadasPorDia} tareas hoy. Vuelve a intentarlo mañana.`);
        }
        if (t.action === 'contenido') {
            const delDia = await this.tareas.find({ where: { store: { id: storeId }, action: 'contenido', status: In(['aplicando', 'aplicada']), decidedAt: MoreThan(desde) }, select: { id: true, items: true } });
            const usados = delDia.reduce((n, x) => n + x.items.filter((i) => i.destino !== 'no').length, 0);
            if (usados + aplicables.length > LIMITES.contenidoPorDia) throw new BadRequestException(`Esta tienda ya usó la IA para completar ${usados} productos hoy; el tope es ${LIMITES.contenidoPorDia} por día. Vuelve a intentarlo mañana.`);
        }
        // Una sola persona la toma: dos clics (o dos aprobadores) no la aplican dos veces.
        const inicio = new Date();
        const tomada = await this.tareas.update({ id, status: In(['propuesta', 'por_aprobar']) }, { status: 'aplicando', decidedBy: { id: userId } as any, decidedAt: inicio });
        if (!tomada.affected) throw new BadRequestException('Esta tarea ya se está aplicando.');

        const alcance: Alcance = { userId, storeId };
        if (t.action === 'contenido') {
            await this.aplicarContenido(t, alcance, aplicables);
            return this.vista(await this.tarea(storeId, id));
        }
        const resultados: ResultadoDeItem[] = [];
        for (const item of aplicables) resultados.push(await this.ejecutar(t, item, alcance));
        // Para poder retirar lo pendiente al deshacer: qué solicitudes de Revisión salieron de esta tarea.
        const conPendiente = resultados.filter((r) => r.resultado === 'pendiente de aprobación').map((r) => r.productId);
        if (conPendiente.length) {
            const campos = t.action === 'stock' ? ['stock'] : t.action === 'descuento' ? ['promo'] : ['price'];
            const pendientes = await this.acciones.pendientesDesde(alcance, conPendiente, inicio, campos).catch(() => [] as { id: string; productId: string; field: string }[]);
            for (const r of resultados) r.solicitudes = pendientes.filter((p) => p.productId === r.productId).map((p) => p.id);
        }
        await this.tareas.update({ id }, { status: 'aplicada', result: resultados, appliedAt: new Date() });
        return this.vista(await this.tarea(storeId, id));
    }

    /** Quien no puede aplicar la deja lista para que alguien con permiso la apruebe; a esas personas les llega un correo. */
    async pedirAprobacion(userId: string, storeId: string, id: string) {
        const t = await this.tarea(storeId, id);
        if (t.status !== 'propuesta') throw new BadRequestException('Esta tarea ya no es una propuesta.');
        if (!t.items.some((i) => i.destino !== 'no')) throw new BadRequestException('No hay nada que aprobar: ningún producto cambiaría.');
        await this.tareas.update({ id, status: 'propuesta' }, { status: 'por_aprobar' });
        void this.avisarAprobadores(userId, storeId, t);
        return this.vista(await this.tarea(storeId, id));
    }

    private async avisarAprobadores(userId: string, storeId: string, t: TareaIa): Promise<void> {
        try {
            if (!this.mail) return;
            const [store, miembros, aCargo] = await Promise.all([
                this.stores.findOne({ where: { id: storeId }, select: { id: true, name: true } }),
                this.miembros.find({ where: { store: { id: storeId } }, relations: { user: true, customRole: true } }),
                this.asignaciones.find({ where: { store: { id: storeId } }, relations: { user: true } }),
            ]);
            const permiso = PERMISO_DE_ACCION[t.action];
            const correos = new Set<string>();
            for (const x of miembros) {
                const p = permisosEfectivos(x.role, x.customRole);
                if (x.user.id !== userId && x.user.isActive !== false && x.user.email && p.includes('cambios.aprobar') && p.includes(permiso)) correos.add(x.user.email);
            }
            for (const a of aCargo) if (a.user.id !== userId && a.user.isActive !== false && a.user.email) correos.add(a.user.email);
            for (const correo of correos) {
                await this.mail.sendAvisoDeEstrategia(correo, {
                    storeName: store?.name ?? 'una tienda',
                    subject: `Tarea de la IA por aprobar: ${ETIQUETA_DE_ACCION[t.action]}`,
                    heading: 'Tarea de la IA por aprobar',
                    intro: `${nombreDe(t.createdBy) ?? 'Alguien'} pidió esto y necesita que lo apruebes. ${t.summary}`,
                    title: t.instruction,
                    lines: t.items.filter((i) => i.destino !== 'no').slice(0, 6).map((i) => `${i.name}: ${i.antes} → ${i.despues}`),
                    comment: null,
                }).catch((e) => this.logger.error(`No se pudo avisar a ${correo}: ${e?.message}`));
            }
        } catch (e: any) {
            this.logger.error(`No se pudo avisar de la tarea ${t.id}: ${e?.message}`);
        }
    }

    /** Descartar una propuesta: quien la creó o quien puede aprobar cambios. */
    async descartar(userId: string, storeId: string, id: string, permisos: readonly string[] | undefined) {
        const t = await this.tarea(storeId, id);
        if (t.createdBy?.id !== userId && !permisos?.includes('cambios.aprobar')) throw new ForbiddenException('Solo quien la pidió o quien puede aprobar cambios la descarta.');
        const r = await this.tareas.update({ id, status: In(['propuesta', 'por_aprobar']) }, { status: 'descartada', decidedBy: { id: userId } as any, decidedAt: new Date() });
        if (!r.affected) throw new BadRequestException('Esta tarea ya se aplicó o se descartó.');
        return this.vista(await this.tarea(storeId, id));
    }

    /**
     * Deshacer lo que se pudo. Lo guardado vuelve a su valor, lo que sigue esperando en Revisión se retira, y lo pausado se
     * reanuda (y viceversa). Lo que ya se aprobó y se envió a un canal no se deshace solo: se avisa para cambiarlo de nuevo.
     */
    async deshacer(userId: string, storeId: string, id: string, permisos: readonly string[] | undefined) {
        const t = await this.tarea(storeId, id);
        this.exigirPermisos(t.action, permisos);
        if (t.status !== 'aplicada') throw new BadRequestException('Solo se puede deshacer una tarea que ya se aplicó, y una sola vez.');
        if (t.action === 'contenido') throw new BadRequestException('Completar con IA no se deshace: solo llenó campos que estaban vacíos. Si algo no te gusta, edítalo en el producto.');
        const tomada = await this.tareas.update({ id, status: 'aplicada' }, { status: 'deshecha', undoneAt: new Date() });
        if (!tomada.affected) throw new BadRequestException('Esta tarea ya se deshizo.');

        const a: Alcance = { userId, storeId };
        const porProducto = new Map(t.items.map((i) => [i.productId, i]));
        const salida: ResultadoDeItem[] = [];
        for (const r of t.result ?? []) {
            const item = porProducto.get(r.productId)!;
            const base = { productId: r.productId, sku: r.sku };
            try {
                if (r.resultado === 'pendiente de aprobación') {
                    const ids = r.solicitudes ?? [];
                    if (!ids.length) { salida.push({ ...base, resultado: 'revisar', detalle: 'No encontré las solicitudes pendientes: revísalas en Marketplaces → Revisión.' }); continue; }
                    const aunPendientes = await this.acciones.sigueEsperando(a, ids);
                    for (const solicitud of aunPendientes) await this.acciones.rechazar(a, solicitud, 'Deshecho desde Estrategia.').catch(() => undefined);
                    salida.push(aunPendientes.size === ids.length
                        ? { ...base, resultado: 'retirado', detalle: 'La solicitud pendiente se retiró de Revisión.' }
                        : { ...base, resultado: 'ya enviado', detalle: 'Ya se aprobó y se envió al canal: hay que volver a cambiarlo.' });
                } else if (r.resultado === 'aplicado' && t.action === 'stock') {
                    // Si hubo ventas o cambios después, volver al número viejo los pisaría: se deja para revisar.
                    const ahora = await this.acciones.ficha(a, r.productId);
                    if (ahora.stock !== item.nuevoStock) { salida.push({ ...base, resultado: 'revisar', detalle: `El stock ya cambió (ahora ${ahora.stock}): ajústalo a mano en la app.` }); continue; }
                    const x: any = await this.acciones.inventario(a, { id: r.productId, stock: item.antesStock });
                    salida.push({ ...base, resultado: x.resultado === 'aplicado' ? 'deshecho' : 'revisar', detalle: x.detalle });
                } else if (r.resultado === 'aplicado' && t.action === 'renombrar') {
                    // Si alguien lo volvió a cambiar, no se pisa su cambio.
                    const ahora = await this.acciones.ficha(a, r.productId);
                    if (ahora.name !== item.nuevoNombre) { salida.push({ ...base, resultado: 'revisar', detalle: `El nombre ya cambió (ahora «${ahora.name}»): cámbialo a mano en la app.` }); continue; }
                    const x = await this.acciones.renombrar(a, r.productId, item.antesNombre!);
                    salida.push({ ...base, resultado: x.resultado === 'aplicado' ? 'deshecho' : 'revisar', detalle: x.detalle });
                } else if (r.resultado === 'aplicado' && t.action === 'precio') {
                    const x: any = await this.acciones.inventario(a, { id: r.productId, price: item.antesPrecio ?? undefined });
                    salida.push({ ...base, resultado: x.resultado === 'aplicado' ? 'deshecho' : 'revisar', detalle: x.detalle });
                } else if (r.resultado === 'aplicado' && t.action === 'descuento') {
                    if (item.antesDescuento !== null && item.antesDescuento !== undefined) { salida.push({ ...base, resultado: 'revisar', detalle: 'Tenía otro descuento antes: restáuralo en la app.' }); continue; }
                    const x: any = await this.acciones.descuento(a, { id: r.productId, quitar: true });
                    salida.push({ ...base, resultado: x.resultado === 'aplicado' ? 'deshecho' : 'revisar', detalle: x.detalle });
                } else if ((r.resultado === 'hecho' || r.resultado === 'parcial') && (t.action === 'apagar' || t.action === 'prender')) {
                    const x: any = await this.acciones.pausarOReanudar(a, t.action === 'apagar' ? 'resume' : 'pause', r.productId);
                    salida.push({ ...base, resultado: x.resultado === 'hecho' ? 'deshecho' : 'revisar', detalle: x.detalle });
                } else {
                    salida.push({ ...base, resultado: 'sin cambios', detalle: 'Esta tarea no cambió nada en este producto.' });
                }
            } catch (e: any) {
                salida.push({ ...base, resultado: 'revisar', detalle: e instanceof HttpException ? e.message : 'Ocurrió un error: revísalo en la app.' });
            }
        }
        await this.tareas.update({ id }, { undoResult: salida });
        return this.vista(await this.tarea(storeId, id));
    }
}
