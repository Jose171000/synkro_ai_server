import { QueueMaintenanceService } from './common/queue-maintenance.service';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import * as Joi from 'joi';
import { AuthModule } from './auth/auth.module';
import { ActivityModule } from './activity/activity.module';
import { UsersModule } from './users/user.module';
import { ProductModule } from './products/products.module';
import { AiModule } from './ai/ai.module';
import { BullModule } from '@nestjs/bullmq';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { RedisThrottlerStorage } from './common/redis-throttler.storage';
import { APP_GUARD } from '@nestjs/core';
import { BulkUploadModule } from './bulk-upload/bulk-upload.module';
import { CategoryModule } from './categories/category.module';
import { RedisModule } from './redis/redis.module';
import { MailModule } from './mail/mail.module';
import { UploadModule } from './upload/upload.module';
import { ExportModule } from './export/export.module';
import { SyncModule } from './sync/sync.module';
import { StoresModule } from './stores/stores.module';
import { AdminModule } from './admin/admin.module';
import { EstrategiaModule } from './estrategia/estrategia.module';
import { TareasIaModule } from './tareas-ia/tareas-ia.module';
import { ReunionesModule } from './reuniones/reuniones.module';
import { ReportsModule } from './reports/reports.module';
import { CrmModule } from './crm/crm.module';
import { NotificationsModule } from './notifications/notifications.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { McpModule } from './mcp/mcp.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: Joi.object({
        DB_HOST: Joi.string().required(),
        DB_PORT: Joi.number().default(5432),
        DB_USERNAME: Joi.string().required(),
        DB_PASSWORD: Joi.string().required(),
        DB_NAME: Joi.string().required(),
        JWT_SECRET: Joi.string().required(),
        // Cifra las credenciales de marketplaces guardadas en la base de datos.
        // Es obligatoria a propósito: si falta, el servidor no arranca en vez de
        // volver a guardar tokens en texto plano sin que nadie se entere.
        CREDENTIALS_ENCRYPTION_KEY: Joi.string().required(),
        NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
        MAIL_HOST: Joi.string().default('smtp.gmail.com'),
        MAIL_PORT: Joi.number().default(587),
        MAIL_USER: Joi.string().required(),
        MAIL_PASS: Joi.string().required(),
        MAIL_FROM: Joi.string().required(),
        FRONTEND_URL: Joi.string().default('http://localhost:3000'),
        CLOUDINARY_CLOUD_NAME: Joi.string().required(),
        CLOUDINARY_API_KEY: Joi.string().required(),
        CLOUDINARY_API_SECRET: Joi.string().required(),
        OPENAI_API_KEY: Joi.string().required(),
        DEEPSEEK_API_KEY: Joi.string().required(),
        REDIS_HOST: Joi.string().default('127.0.0.1'),
        REDIS_PORT: Joi.number().default(6379),
        REDIS_PASSWORD: Joi.string().optional().allow(''),
        MELI_CLIENT_ID: Joi.string().optional().allow(''),
        MELI_CLIENT_SECRET: Joi.string().optional().allow(''),
        MELI_REDIRECT_URI: Joi.string().optional().allow(''),
        MELI_SITE_ID: Joi.string().default('MPE'),
        MELI_CURRENCY_ID: Joi.string().default('PEN'),
        // Moneda de la instalación cuando el marketplace no la indica y la
        // cuenta no la tiene guardada. ISO 4217: PEN, COP, CLP...
        DEFAULT_CURRENCY: Joi.string().length(3).uppercase().default('PEN'),
        MELI_LISTING_TYPE_ID: Joi.string().default('gold_special'),
        ADMIN_EMAILS: Joi.string().optional().allow(''),
        // Dirección pública de este servidor. Falabella la necesita para
        // avisar de las ventas; sin ella no se puede registrar el webhook.
        PUBLIC_API_URL: Joi.string().optional().allow(''),
        // Si está definida, los correos salen por la API HTTP de Brevo
        // (necesario donde el hosting bloquea SMTP). Si no, se usa SMTP.
        BREVO_API_KEY: Joi.string().optional().allow(''),
      }),
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        type: 'postgres',
        host: process.env.DB_HOST,
        port: parseInt(process.env.DB_PORT || '5432'),
        username: process.env.DB_USERNAME,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        entities: [__dirname + '/**/*.entity{.ts,.js}'],
        migrations: [__dirname + '/migrations/*{.ts,.js}'],
        // Las migraciones pendientes se aplican al arrancar, así que un
        // despliegue deja la base al día sin ejecutar comandos a mano.
        migrationsRun: true,
        // Apagado por defecto. Antes iba encendido (y con un typo, 'productions',
        // que lo dejaba encendido también en producción): TypeORM alteraba el
        // esquema solo en cada despliegue y un renombre podía borrar una columna
        // con datos dentro. Ahora el esquema solo cambia por una migración
        // revisada. DB_SYNCHRONIZE=true lo reactiva para experimentar en local.
        synchronize: process.env.DB_SYNCHRONIZE === 'true',
      }),
      inject: [ConfigService],
    }),
    // Límite de peticiones por IP: frena fuerza bruta contra el login
    // y el abuso de los endpoints públicos (webhooks, recuperación).
    ThrottlerModule.forRootAsync({
      imports: [RedisModule],
      inject: [RedisThrottlerStorage],
      useFactory: (storage: RedisThrottlerStorage) => ({
        // El contador vive en Redis: así el límite es el mismo aunque
        // el hosting levante varias instancias.
        storage,
        throttlers: [
          { name: 'short', ttl: 1000, limit: 10 },
          { name: 'medium', ttl: 60_000, limit: 120 },
        ],
      }),
    }),
    AuthModule,
    ActivityModule,
    UsersModule,
    ProductModule,
    AiModule,
    CategoryModule,
    BullModule.forRoot({
      connection: {
        host: process.env.REDIS_HOST || '127.0.0.1',
        port: parseInt(process.env.REDIS_PORT || '6379'),
        password: process.env.REDIS_PASSWORD || "",
      },
      // Sin esto BullMQ guarda en Redis el historial de TODOS los trabajos terminados, para siempre, hasta llenar el disco.
      defaultJobOptions: {
        removeOnComplete: { age: 3600, count: 500 },
        removeOnFail: { age: 3 * 24 * 3600, count: 1000 },
      },
    }),
    BulkUploadModule,
    RedisModule,
    MailModule,
    UploadModule,
    ExportModule,
    SyncModule,
    StoresModule,
    AdminModule,
    EstrategiaModule,
    TareasIaModule,
    ReunionesModule,
    ReportsModule,
    CrmModule,
    NotificationsModule,
    DashboardModule,
    McpModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    QueueMaintenanceService,
  ],
})
export class AppModule { }
