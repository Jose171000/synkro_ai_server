import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CategoriaBloqueada } from './entities/categoria-bloqueada.entity';
import { MarketplaceCategory } from './entities/marketplace-category.entity';
import { Product } from '../products/entities/product.entity';
import { CategoriasBloqueadasService } from './categorias-bloqueadas.service';
import { User } from '../users/entities/user.entity';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
    imports: [NotificationsModule, TypeOrmModule.forFeature([CategoriaBloqueada, MarketplaceCategory, Product, User])],
    providers: [CategoriasBloqueadasService],
    exports: [CategoriasBloqueadasService],
})
export class CategoriasBloqueadasModule { }
