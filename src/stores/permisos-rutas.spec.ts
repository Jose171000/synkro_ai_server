import 'reflect-metadata';
import { SyncController } from '../sync/sync.controller';
import { ProductsController } from '../products/products.controller';
import { BulkUploadController } from '../bulk-upload/bulk-upload.controller';
import { FalabellaPrepController } from '../ai/falabella-prep.controller';
import { DashboardController } from '../dashboard/dashboard.controller';
import { ExportController } from '../export/export.controller';
import { ReportsController } from '../reports/reports.controller';
import { EstrategiaController } from '../estrategia/estrategia.controller';
import { PlanController } from '../estrategia/plan.controller';
import { SolicitudesController } from '../estrategia/solicitudes.controller';
import { CheckinsController } from '../estrategia/checkins.controller';
import { EspacioController } from '../estrategia/espacio.controller';
import { ReunionesController } from '../reuniones/reuniones.controller';
import { TareasIaController } from '../tareas-ia/tareas-ia.controller';
import { STORE_PERMISSION_KEY, STORE_ROLE_KEY, StoreAccessGuard } from './store-access.guard';
import { esPermiso } from './permissions';

const CONTROLADORES = [SyncController, ProductsController, BulkUploadController, FalabellaPrepController, DashboardController, ExportController, ReportsController, EstrategiaController, PlanController, SolicitudesController, EspacioController, CheckinsController, ReunionesController, TareasIaController];
const VERBOS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];

/** Cada ruta de la aplicación que depende de una tienda, con el guard de tienda y su permiso, según Nest. */
function rutasDeTienda() {
    const filas: { clave: string; guard: boolean; permiso: string | undefined; rol: string | undefined }[] = [];
    for (const C of CONTROLADORES) {
        const base = Reflect.getMetadata('path', C);
        const guardClase = (Reflect.getMetadata('__guards__', C) ?? []).includes(StoreAccessGuard);
        for (const nombre of Object.getOwnPropertyNames(C.prototype)) {
            const h = (C.prototype as any)[nombre];
            if (nombre === 'constructor' || typeof h !== 'function') continue;
            const metodo = Reflect.getMetadata('method', h);
            if (metodo === undefined) continue;
            const ruta = Reflect.getMetadata('path', h);
            filas.push({
                clave: `${C.name.replace('Controller', '')} ${VERBOS[metodo]} /${[base, ruta === '/' ? '' : ruta].filter(Boolean).join('/')}`,
                guard: guardClase || (Reflect.getMetadata('__guards__', h) ?? []).includes(StoreAccessGuard),
                permiso: Reflect.getMetadata(STORE_PERMISSION_KEY, h) ?? Reflect.getMetadata(STORE_PERMISSION_KEY, C),
                rol: Reflect.getMetadata(STORE_ROLE_KEY, h) ?? Reflect.getMetadata(STORE_ROLE_KEY, C),
            });
        }
    }
    return filas;
}

/**
 * LA TABLA DE PERMISOS POR RUTA (docs/roles-de-tienda.md). Si cambias el permiso de una ruta, o agregas una ruta de tienda, esta
 * prueba falla a propósito: quien lo haga debe actualizar la tabla a la vista de todos.
 */
const TABLA: Record<string, string> = {
    'Estrategia GET /estrategia/tareas': 'estrategia.ver',
    'Plan GET /estrategia/plan': 'estrategia.ver',
    // Preparar y quitar check-ins exige ser de la agencia; contestar, ser de la agencia o tener solicitudes.crear (se comprueba en el servicio).
    'Checkins GET /estrategia/checkins/:projectId': 'estrategia.ver',
    'Checkins POST /estrategia/checkins/:projectId': 'estrategia.ver',
    'Checkins DELETE /estrategia/checkins/:projectId/:id': 'estrategia.ver',
    'Checkins POST /estrategia/checkins/:projectId/:id/respuesta': 'estrategia.ver',
    // Escribir exige además ser de la agencia o tener solicitudes.crear (se comprueba en el servicio).
    'Espacio GET /estrategia/espacio/:projectId': 'estrategia.ver',
    // Solo la agencia mueve la colina (se comprueba en el servicio).
    'Espacio PUT /estrategia/espacio/:projectId/colina': 'estrategia.ver',
    'Espacio POST /estrategia/espacio/:projectId/mensajes': 'estrategia.ver',
    'Espacio DELETE /estrategia/espacio/:projectId/mensajes/:id': 'estrategia.ver',
    'Espacio POST /estrategia/espacio/:projectId/documentos': 'estrategia.ver',
    'Espacio POST /estrategia/espacio/:projectId/documentos/archivo': 'estrategia.ver',
    'Espacio GET /estrategia/espacio/:projectId/documentos/:id/archivo': 'estrategia.ver',
    'Espacio DELETE /estrategia/espacio/:projectId/documentos/:id': 'estrategia.ver',
    'Solicitudes GET /estrategia/solicitudes': 'estrategia.ver',
    'Solicitudes POST /estrategia/solicitudes': 'solicitudes.crear',
    'Solicitudes POST /estrategia/solicitudes/chat': 'solicitudes.crear',
    // Además exige ser de la agencia (se comprueba en el servicio).
    'Solicitudes POST /estrategia/solicitudes/:id/convertir': 'estrategia.ver',
    'Reuniones GET /estrategia/reuniones': 'estrategia.ver',
    'Reuniones GET /estrategia/reuniones/realizadas': 'estrategia.ver',
    'Reuniones GET /estrategia/reuniones/:id/transcripcion': 'estrategia.ver',
    'Reuniones GET /estrategia/reuniones/:id/detalle': 'estrategia.ver',
    // Además exige ser de la agencia (se comprueba en el servicio).
    'Reuniones POST /estrategia/reuniones/:id/transcripcion': 'estrategia.ver',
    'Reuniones GET /estrategia/reuniones/horarios': 'reuniones.reservar',
    'Reuniones POST /estrategia/reuniones': 'reuniones.reservar',
    'Reuniones DELETE /estrategia/reuniones/:id': 'reuniones.reservar',
    // Preparar solo propone. Aplicar y deshacer exigen además poder aprobar cambios y el permiso de lo que toca (en el servicio).
    'TareasIa GET /estrategia/tareas-ia': 'estrategia.ver',
    'TareasIa POST /estrategia/tareas-ia/preparar': 'solicitudes.crear',
    'TareasIa POST /estrategia/tareas-ia/:id/aplicar': 'estrategia.ver',
    'TareasIa POST /estrategia/tareas-ia/:id/pedir-aprobacion': 'solicitudes.crear',
    'TareasIa POST /estrategia/tareas-ia/:id/descartar': 'solicitudes.crear',
    'TareasIa POST /estrategia/tareas-ia/:id/deshacer': 'estrategia.ver',
    'Plan PUT /estrategia/plan/objetivo': 'estrategia.ver',
    // El cliente con permiso de aprobar propone; la agencia lo deja en vigor (se comprueba en el servicio).
    'Plan POST /estrategia/plan/objetivo/entender': 'estrategia.aprobar',
    'Plan POST /estrategia/plan/objetivo/proponer': 'estrategia.aprobar',
    // Solo la agencia (se comprueba en el servicio).
    'Plan POST /estrategia/plan/objetivo/propuesta/aprobar': 'estrategia.ver',
    'Plan POST /estrategia/plan/objetivo/propuesta/rechazar': 'estrategia.ver',
    'Plan POST /estrategia/plan/proyectos': 'estrategia.ver',
    'Plan PATCH /estrategia/plan/proyectos/:id': 'estrategia.ver',
    'Plan DELETE /estrategia/plan/proyectos/:id': 'estrategia.ver',
    // Escribir exige además ser de la agencia (estrategia.spec.ts): no es un permiso que el cliente pueda tener.
    'Estrategia POST /estrategia/tareas': 'estrategia.ver',
    'Estrategia PATCH /estrategia/tareas/:id': 'estrategia.ver',
    'Estrategia DELETE /estrategia/tareas/:id': 'estrategia.ver',
    'Estrategia POST /estrategia/tareas/:id/revision': 'estrategia.aprobar',
    'Sync GET /sync/connections': 'canales.ver',
    // Además solo superadmin (RolesGuard).
    'Sync GET /sync/intercorp/productos': 'canales.conectar',
    'Sync GET /sync/intercorp/products/:id/publish-preview': 'canales.publicar',
    'Sync GET /sync/intercorp/relaciones': 'canales.conectar',
    'Sync GET /sync/intercorp/relaciones/plantilla': 'canales.conectar',
    'Sync GET /sync/mass-removal/preview': 'canales.publicar',
    'Sync GET /sync/mass-removal/status': 'canales.publicar',
    'Sync POST /sync/mass-removal': 'canales.publicar',
    // Además solo superadmin (RolesGuard).
    'Sync GET /sync/falabella/blocked-categories': 'canales.conectar',
    'Sync POST /sync/falabella/blocked-categories': 'canales.conectar',
    'Sync DELETE /sync/falabella/blocked-categories/:categoryId': 'canales.conectar',
    'Sync GET /sync/ripley/diagnostico': 'canales.conectar',
    'Sync GET /sync/ripley/categorias': 'canales.conectar',
    'Sync GET /sync/ripley/brands': 'canales.publicar',
    'Sync GET /sync/ripley/brands/check': 'canales.publicar',
    'Sync GET /sync/ripley/vista-previa-envio': 'canales.conectar',
    'Sync POST /sync/ripley/colores-ia': 'canales.conectar',
    'Sync POST /sync/listings/:id/resend-stock': 'inventario.editar',
    'Sync POST /sync/listings/resend-stock': 'inventario.editar',
    'Sync POST /sync/intercorp/connect': 'canales.conectar',
    'Sync POST /sync/intercorp/products/:id/publish': 'canales.publicar',
    'Sync POST /sync/intercorp/relaciones/plantilla': 'canales.conectar',
    'Sync POST /sync/listings/:id/resend-price': 'inventario.editar',
    'Sync POST /sync/listings/:id/promo': 'inventario.editar',
    'Sync POST /sync/orders/:id/restock': 'ventas.registrar',
    'Sync GET /sync/mercadolibre/auth-url': 'canales.conectar',
    'Sync GET /sync/mercadolibre/listings/:listingId/discount-diagnosis': 'canales.ver',
    'Sync GET /sync/woocommerce/categories': 'canales.ver',
    'Sync POST /sync/yavendio/connect': 'canales.conectar',
    'Sync GET /sync/yavendio/import/products': 'canales.conectar',
    'Sync POST /sync/yavendio/import/products/link': 'canales.conectar',
    'Sync POST /sync/yavendio/import/orders': 'canales.conectar',
    'Sync POST /sync/falabella/connect': 'canales.conectar',
    'Sync POST /sync/woocommerce/connect': 'canales.conectar',
    'Sync POST /sync/shopify/connect': 'canales.conectar',
    'Sync POST /sync/ripley/connect': 'canales.conectar',
    'Sync POST /sync/channels/:marketplace/listings/import': 'canales.conectar',
    'Sync GET /sync/listings': 'canales.ver',
    'Sync DELETE /sync/connections/:connectionId': 'canales.conectar',
    'Sync POST /sync/products/:id/publish': 'canales.publicar',
    'Sync GET /sync/falabella/categories': 'canales.publicar',
    'Sync POST /sync/falabella/categories/refresh': 'canales.publicar',
    'Sync GET /sync/falabella/groups/:groupId/category-status': 'canales.ver',
    'Sync POST /sync/falabella/groups/:groupId/complete-category': 'canales.publicar',
    'Sync GET /sync/falabella/categories/obsoletas': 'canales.ver',
    'Sync GET /sync/falabella/categories/:categoryId': 'canales.publicar',
    'Sync GET /sync/falabella/categories/:categoryId/fields': 'canales.publicar',
    'Sync GET /sync/falabella/categories/:categoryId/variants': 'canales.publicar',
    'Sync GET /sync/products/:id/sheet': 'productos.ver',
    'Sync PATCH /sync/products/:id/sheet': 'productos.editar',
    'Sync PATCH /sync/groups/:groupId/sheet': 'productos.editar',
    'Sync GET /sync/groups/:groupId/prices': 'productos.ver',
    'Sync PATCH /sync/groups/:groupId/channel-prices': 'productos.editar',
    'Sync PATCH /sync/groups/:groupId/inventory': 'inventario.editar',
    'Sync POST /sync/change-requests/approve-many': 'cambios.aprobar',
    'Sync POST /sync/change-requests/reject-many': 'cambios.aprobar',
    'Sync POST /sync/products/:id/sheet/sync': 'canales.publicar',
    'Sync GET /sync/falabella/brands': 'canales.publicar',
    'Sync POST /sync/mercadolibre/products/:id/link': 'canales.publicar',
    'Sync PATCH /sync/falabella/products/:id/brand': 'canales.publicar',
    'Sync PATCH /sync/ripley/products/:id/brand': 'canales.publicar',
    'Sync POST /sync/ripley/products/:id/publish-preview': 'canales.publicar',
    'Sync POST /sync/ripley/products/:id/publish': 'canales.publicar',
    'Sync GET /sync/ripley/imports/:importId': 'canales.publicar',
    'Sync POST /sync/ripley/products/:id/register-sent': 'canales.publicar',
    'Sync POST /sync/ripley/products/:id/link-offer': 'canales.publicar',
    'Sync GET /sync/ripley/skus-en-ripley': 'canales.publicar',
    'Sync PATCH /sync/ripley/products/:id/preparation': 'canales.publicar',
    'Sync GET /sync/ripley/categories': 'canales.publicar',
    'Sync GET /sync/ripley/categories/:id/fields': 'canales.publicar',
    'Sync GET /sync/ripley/lists/:code/values': 'canales.publicar',
    'Sync PATCH /sync/falabella/products/:id/preparation': 'canales.publicar',
    'Sync POST /sync/falabella/publish': 'canales.publicar',
    'Sync POST /sync/bulk-publish': 'canales.publicar',
    'Sync POST /sync/bulk-publish/preview': 'canales.publicar',
    'Sync PATCH /sync/products/:id/inventory': 'inventario.editar',
    'Sync POST /sync/falabella/variants/group': 'canales.publicar',
    'Sync POST /sync/products/mark-imported': 'canales.conectar',
    'Sync POST /sync/channels/verify': 'canales.conectar',
    'Sync POST /sync/mercadolibre/duplicates/:action': 'canales.conectar',
    'Sync POST /sync/products/:id/channels/:action': 'canales.publicar',
    'Sync POST /sync/products/:id/channels-group/:action': 'canales.publicar',
    'Sync PATCH /sync/products/:id/promo': 'inventario.editar',
    'Sync PATCH /sync/products/:id/web-price': 'inventario.editar',
    'Sync GET /sync/change-requests': 'canales.ver',
    'Sync GET /sync/change-requests/history': 'canales.ver',
    'Sync POST /sync/change-requests/retry-rate-limited': 'cambios.aprobar',
    'Sync POST /sync/change-requests/retry-errors': 'cambios.aprobar',
    'Sync POST /sync/change-requests/:id/approve': 'cambios.aprobar',
    'Sync POST /sync/change-requests/:id/reject': 'cambios.aprobar',
    'Sync GET /sync/settings': 'canales.ver',
    'Sync PATCH /sync/settings/review-mode': 'cambios.aprobar',
    'Sync GET /sync/products/:id/status': 'canales.ver',
    'Sync POST /sync/falabella/webhook/register': 'canales.conectar',
    'Sync POST /sync/falabella/listings/import': 'canales.conectar',
    'Sync POST /sync/falabella/orders/sync': 'ventas.registrar',
    'Sync GET /sync/orders': 'ventas.ver',
    'Sync GET /sync/orders/export': 'ventas.descargar',
    'Sync GET /sync/orders/manual/products': 'ventas.registrar',
    'Sync PUT /sync/intercorp/products/:id/upc': 'canales.publicar',
    'Sync PUT /sync/orders/manual/:id': 'ventas.registrar',
    'Sync DELETE /sync/orders/manual/:id': 'ventas.registrar',
    'Sync GET /sync/orders/manual/template': 'ventas.registrar',
    'Sync POST /sync/orders/manual': 'ventas.registrar',
    'Sync POST /sync/orders/manual/import': 'ventas.registrar',
    'Sync GET /sync/orders/:id': 'ventas.ver',
    'Sync POST /sync/mercadolibre/listings/import': 'canales.conectar',
    'Sync POST /sync/listings/refresh': 'canales.conectar',
    'Sync POST /sync/orders/import-history': 'canales.conectar',
    'Sync POST /sync/orders/sync': 'ventas.registrar',
    'Products POST /products': 'productos.editar',
    'Products POST /products/with-files': 'productos.editar',
    'Products GET /products/sku/next': 'productos.editar',
    'Products POST /products/groups': 'productos.editar',
    'Products POST /products/ai-batch': 'productos.editar',
    'Products GET /products/ai-batch/:batchId': 'productos.editar',
    'Sync POST /sync/discounts/apply': 'inventario.editar',
    'Sync POST /sync/discounts/remove': 'inventario.editar',
    'Sync POST /sync/falabella/resend-images': 'canales.publicar',
    'Sync POST /sync/woocommerce/products/:id/category': 'canales.publicar',
    'Products POST /products/variants/detect': 'productos.editar',
    'Products GET /products/groups/:id': 'productos.ver',
    'Products PATCH /products/groups/:id': 'productos.editar',
    'Products GET /products/groups/:id/variant-compat': 'canales.publicar',
    'Products POST /products/groups/:id/channel-values/suggest': 'canales.publicar',
    'Products POST /products/channel-fix/:id/suggest': 'canales.publicar',
    'Products POST /products/channel-fix/:id/apply': 'canales.publicar',
    'Products POST /products/groups/:id/channel-values/apply': 'canales.publicar',
    'Products POST /products/groups/:id/generate-ai': 'productos.editar',
    'Products POST /products/groups/:id/align-axes': 'productos.editar',
    'Products PATCH /products/groups/:id/axes': 'productos.editar',
    'Products POST /products/groups/:id/change-code': 'productos.editar',
    'Products POST /products/:id/variants': 'productos.editar',
    'Products POST /products/with-ai': 'productos.editar',
    'Products POST /products/with-ai/with-files': 'productos.editar',
    'Products GET /products/overview': 'productos.ver',
    'Products GET /products/summary': 'productos.ver',
    'Products GET /products': 'productos.ver',
    'Products GET /products/:id': 'productos.ver',
    'Products POST /products/:id/prepare-intercorp': 'canales.publicar',
    'Products POST /products/:id/prepare-ripley': 'canales.publicar',
    'Products POST /products/:id/ripley/fill-attributes': 'canales.publicar',
    'Products POST /products/:id/generate-ai': 'productos.editar',
    'Products PATCH /products/:id': 'productos.editar',
    'Products DELETE /products/:id': 'productos.eliminar',
    'Products POST /products/bulk-delete': 'productos.eliminar',
    'BulkUpload GET /bulk-upload/products/template': 'productos.editar',
    'BulkUpload POST /bulk-upload/products': 'productos.editar',
    'BulkUpload GET /bulk-upload/products/batches': 'productos.editar',
    'BulkUpload GET /bulk-upload/products/batches/:batchId': 'productos.editar',
    'BulkUpload GET /bulk-upload/products/progress/:batchId': 'productos.editar',
    'BulkUpload POST /bulk-upload/products/retry/:batchId': 'productos.editar',
    'BulkUpload GET /bulk-upload/products/bulk-edit/template': 'productos.editar',
    'BulkUpload POST /bulk-upload/products/bulk-edit/preview': 'productos.editar',
    'BulkUpload POST /bulk-upload/products/bulk-edit/apply': 'productos.editar',
    'BulkUpload POST /bulk-upload/products/edit': 'productos.editar',
    'BulkUpload GET /bulk-upload/products/edit/status': 'productos.editar',
    'FalabellaPrep POST /ai/products/:id/prepare-falabella': 'canales.publicar',
    'FalabellaPrep POST /ai/products/:id/suggest-falabella-attributes': 'canales.publicar',
    'FalabellaPrep POST /ai/products/:id/launch': 'canales.publicar',
    'FalabellaPrep POST /ai/products/:id/update-falabella': 'canales.publicar',
    'Dashboard GET /dashboard/summary': 'analiticas.ver',
    'Dashboard GET /dashboard/insights': 'analiticas.ver',
    'Export GET /export/products/:format': 'productos.descargar',
    'Export GET /export/ai-content/:format': 'productos.descargar',
    'Export GET /export/channel-sheets': 'productos.descargar',
    'Reports GET /reports/config': 'analiticas.ver',
    'Reports GET /reports/sales': 'analiticas.ver',
    'Reports GET /reports/top-products': 'analiticas.ver',
    'Reports GET /reports/export': 'analiticas.ver',
};

describe('permisos de cada ruta de tienda', () => {
    const rutas = rutasDeTienda().filter((r) => r.guard);

    it('la tabla coincide exactamente con lo que exige el código (ni una ruta de más ni de menos)', () => {
        const real = Object.fromEntries(rutas.map((r) => [r.clave, r.permiso ?? `(rol ${r.rol})`]));
        expect(real).toEqual(TABLA);
    });

    it('ninguna ruta con guard de tienda queda sin permiso explícito (antes, sin rol, valía «cualquier miembro»)', () => {
        expect(rutas.filter((r) => !r.permiso).map((r) => r.clave)).toEqual([]);
    });

    it('todos los permisos usados existen en el catálogo', () => {
        for (const r of rutas) expect(esPermiso(r.permiso)).toBe(true);
    });

    it('lo que no tiene guard de tienda es a propósito: webhooks, callback de OAuth, categorías y agencia (superadmin)', () => {
        const sinGuard = rutasDeTienda().filter((r) => !r.guard).map((r) => r.clave).sort();
        expect(sinGuard).toEqual([
            'BulkUpload GET /bulk-upload/categories/edit/status',
            'BulkUpload GET /bulk-upload/categories/status',
            'BulkUpload POST /bulk-upload/categories',
            'BulkUpload POST /bulk-upload/categories/edit',
            'Dashboard DELETE /dashboard/agency/projects/:projectId',
            'Dashboard GET /dashboard/accounts',
            'Dashboard GET /dashboard/agency',
            'Dashboard GET /dashboard/agency/stores/:id',
            'Dashboard PATCH /dashboard/agency/projects/:projectId',
            'Dashboard PATCH /dashboard/agency/stores/:id/plan',
            'Dashboard POST /dashboard/agency/stores/:id/payments',
            'Dashboard POST /dashboard/agency/stores/:id/projects',
            'Sync GET /sync/mercadolibre/callback',
            'Sync POST /sync/webhooks/falabella/:token',
            'Sync POST /sync/webhooks/mercadolibre',
        ]);
    });
});
