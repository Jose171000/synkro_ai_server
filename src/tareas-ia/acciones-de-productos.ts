import { Injectable } from '@nestjs/common';
import { ProductsService } from '../products/products.service';
import { RegeneracionMasivaService } from '../products/regeneracion-masiva.service';
import { cambiarDescuento, cambiarInventario, CambioDeDescuento, pausarOReanudar } from '../mcp/mcp-write-tools';
import type { ServiciosMcp } from '../mcp/mcp-tools';
import type { AccesoMcp } from '../mcp/api-keys.service';
import { ChangeRequestsService } from '../sync/change-requests.service';
import { ListingActionsService } from '../sync/listing-actions.service';
import { SyncService } from '../sync/sync.service';
import type { FichaDeProducto } from './vista-previa';

export interface Alcance {
    userId: string;
    storeId: string;
}

/**
 * Lo que una tarea de la IA hace sobre un producto. Es EXACTAMENTE el camino del asistente por el MCP (docs/mcp.md): lo que no está
 * en ningún canal se guarda al momento, lo publicado queda pendiente de aprobación en Marketplaces → Revisión, y pausar o reanudar
 * actúan al momento. No hay un camino nuevo hacia los canales.
 */
@Injectable()
export class AccionesDeProductos {
    constructor(
        private readonly products: ProductsService,
        private readonly sync: SyncService,
        private readonly canales: ListingActionsService,
        private readonly cambios: ChangeRequestsService,
        private readonly regeneracion: RegeneracionMasivaService,
    ) { }

    private servicios(): ServiciosMcp {
        return { products: this.products, sync: this.sync, canales: this.canales } as unknown as ServiciosMcp;
    }

    private acceso(a: Alcance): AccesoMcp {
        return { userId: a.userId, storeId: a.storeId } as unknown as AccesoMcp;
    }

    async ficha(a: Alcance, id: string): Promise<FichaDeProducto> {
        const e = await this.products.estadoParaCambiarInventario(id, a.userId, a.storeId);
        return { id, sku: e.sku, name: e.name, price: e.price, salePrice: e.salePrice, stock: e.stock, vinculos: e.vinculos };
    }

    /** ¿Ya estuvo en un canal (él o alguna variante de su grupo)? Solo se editan los que nunca estuvieron, como en el MCP. */
    sinPublicar(a: Alcance, id: string) {
        return this.products.estadoParaEditarSinPublicar(id, a.userId, a.storeId);
    }

    /** Cambia solo el nombre, y solo de un producto sin publicar. */
    async renombrar(a: Alcance, id: string, nombre: string): Promise<{ resultado: string; detalle: string }> {
        const estado = await this.sinPublicar(a, id);
        if (estado.vinculado) return { resultado: 'no se hizo', detalle: 'Ya está vinculado a un canal de venta: cámbialo en la app.' };
        await this.products.update(id, { name: nombre } as any, a.userId, a.storeId);
        return { resultado: 'aplicado', detalle: 'Nombre cambiado.' };
    }

    /** Lanza la IA en segundo plano sobre esos productos (solo llena lo vacío). Devuelve la tanda para seguir su avance. */
    iniciarContenido(a: Alcance, ids: string[]) {
        return this.regeneracion.iniciar({ userId: a.userId, storeId: a.storeId }, ids);
    }

    estadoDeContenido(a: Alcance, loteId: string) {
        return this.regeneracion.estado({ userId: a.userId, storeId: a.storeId }, loteId);
    }

    inventario(a: Alcance, cambio: { id: string; price?: number; stock?: number }) {
        return cambiarInventario(this.servicios(), this.acceso(a), cambio);
    }

    descuento(a: Alcance, cambio: CambioDeDescuento) {
        return cambiarDescuento(this.servicios(), this.acceso(a), cambio);
    }

    pausarOReanudar(a: Alcance, accion: 'pause' | 'resume', id: string) {
        return pausarOReanudar(this.servicios(), this.acceso(a), accion, { id });
    }

    /** Las solicitudes (de precio, descuento o stock) que quedaron esperando en Revisión desde ese momento, de esos productos. */
    async pendientesDesde(a: Alcance, productIds: readonly string[], desde: Date, campos: readonly string[] = ['price', 'promo']): Promise<{ id: string; productId: string; field: string }[]> {
        const ids = new Set(productIds);
        const pendientes = await this.cambios.list({ userId: a.userId, storeId: a.storeId }, 'pending');
        return pendientes
            .filter((s) => ids.has(s.product.id) && campos.includes(s.field) && s.createdAt.getTime() >= desde.getTime() - 1000)
            .map((s) => ({ id: s.id, productId: s.product.id, field: s.field }));
    }

    /** Las que de esa lista siguen sin resolverse. */
    async sigueEsperando(a: Alcance, ids: readonly string[]): Promise<Set<string>> {
        const pendientes = await this.cambios.list({ userId: a.userId, storeId: a.storeId }, 'pending');
        const quedan = new Set(pendientes.map((s) => s.id));
        return new Set(ids.filter((id) => quedan.has(id)));
    }

    rechazar(a: Alcance, id: string, motivo: string) {
        return this.cambios.reject(id, { userId: a.userId, storeId: a.storeId }, motivo);
    }
}
