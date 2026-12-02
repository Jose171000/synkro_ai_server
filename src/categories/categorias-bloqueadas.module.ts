import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CategoriaBloqueada } from './entities/categoria-bloqueada.entity';
import { MarketplaceCategory } from './entities/marketplace-category.entity';
import { Product } from '../products/entities/product.entity';
import { CategoriasBloqueadasService } from './categorias-bloqueadas.service';

@Module({
    imports: [TypeOrmModule.forFeature([CategoriaBloqueada, MarketplaceCategory, Product])],
    providers: [CategoriasBloqueadasService],
    exports: [CategoriasBloqueadasService],
})
export class CategoriasBloqueadasModule { }
