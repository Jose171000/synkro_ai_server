import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProductModule } from '../products/products.module';
import { Product } from '../products/entities/product.entity';
import { Store } from '../stores/entities/store.entity';
import { StoreAssignment } from '../stores/entities/store-assignment.entity';
import { StoreMember } from '../stores/entities/store-member.entity';
import { StoresModule } from '../stores/stores.module';
import { User } from '../users/entities/user.entity';
import { SyncModule } from '../sync/sync.module';
import { AccionesDeProductos } from './acciones-de-productos';
import { TareaIa } from './entities/tarea-ia.entity';
import { PlanDeIa } from './plan-de-ia';
import { TareasIaController } from './tareas-ia.controller';
import { TareasIaService } from './tareas-ia.service';

/** Tareas de la IA sobre los productos de una tienda, con vista previa, aprobación y deshacer (docs/modulo-gestion-estrategia.md, 5b). */
// User va aquí porque SectionAccessGuard (que usa el controlador) lee al usuario: sin su repositorio el servidor no arranca.
@Module({
    imports: [StoresModule, ProductModule, SyncModule, TypeOrmModule.forFeature([TareaIa, Product, StoreMember, StoreAssignment, Store, User])],
    controllers: [TareasIaController],
    providers: [TareasIaService, AccionesDeProductos, PlanDeIa],
})
export class TareasIaModule { }
