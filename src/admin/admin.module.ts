import { RedisModule } from '../redis/redis.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { MonthlyBilling } from './entities/monthly-billing.entity';
import { ClientProfile } from './entities/client-profile.entity';
import { Payment } from './entities/payment.entity';
import { User } from '../users/entities/user.entity';
import { Product } from '../products/entities/product.entity';
import { ListingLink } from '../sync/entities/listing-link.entity';
import { MarketplaceConnection } from '../sync/entities/marketplace-connection.entity';
import { MarketplaceOrder } from '../sync/entities/marketplace-order.entity';
import { ReportsModule } from '../reports/reports.module';
import { StoresModule } from '../stores/stores.module';
import { Store } from '../stores/entities/store.entity';
import { SignupsService } from './signups.service';
import { UploadModule } from '../upload/upload.module';
import { SyncModule } from '../sync/sync.module';
import { EliminacionService } from './eliminacion.service';

@Module({
    imports: [
        UploadModule,
        TypeOrmModule.forFeature([
            ClientProfile,
            Payment,
            User,
            Product,
            ListingLink,
            MarketplaceConnection,
            MarketplaceOrder,
            MonthlyBilling,
            Store,
        ]),
        ReportsModule,
        RedisModule,
        StoresModule,
        SyncModule,
    ],
    controllers: [AdminController, BillingController],
    providers: [AdminService, BillingService, SignupsService, EliminacionService],
    exports: [AdminService, BillingService, SignupsService, TypeOrmModule],
})
export class AdminModule { }
