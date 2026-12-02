import { CategoriasBloqueadasModule } from '../categories/categorias-bloqueadas.module';
import { Module } from '@nestjs/common';
import { AiService } from './ai.service';
import { AiController } from './ai.controller';
import { CategoryModule } from '../categories/category.module';
import { SyncModule } from '../sync/sync.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MarketplaceConnection } from '../sync/entities/marketplace-connection.entity';
import { MarketplaceCategory } from '../categories/entities/marketplace-category.entity';
import { MarketplaceValueList } from '../categories/entities/marketplace-value-list.entity';
import { ProductVisionService } from './product-vision.service';
import { ChannelAttributesService } from './channel-attributes.service';
import { FalabellaAutoPrepService } from './falabella-auto-prep.service';
import { FalabellaPrepController } from './falabella-prep.controller';
import { ProductLaunchService } from './product-launch.service';
import { StoresModule } from '../stores/stores.module';
import { Product } from '../products/entities/product.entity';
import { AiUsageLog } from './uso-ia/ai-usage.entity';
import { UsoIaController, UsoIaService } from './uso-ia/uso-ia.service';

@Module({
  imports: [CategoriasBloqueadasModule, CategoryModule, SyncModule, StoresModule, TypeOrmModule.forFeature([MarketplaceConnection, MarketplaceCategory, MarketplaceValueList, Product, AiUsageLog])],
  controllers: [AiController, FalabellaPrepController, UsoIaController],
  providers: [UsoIaService, AiService, ProductVisionService, ChannelAttributesService, FalabellaAutoPrepService, ProductLaunchService],
  exports: [AiService, ProductVisionService, FalabellaAutoPrepService, ProductLaunchService],
})
export class AiModule { }
