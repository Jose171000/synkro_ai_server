import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RedisModule } from '../redis/redis.module';
import { Store } from '../stores/entities/store.entity';
import { StoreAssignment } from '../stores/entities/store-assignment.entity';
import { StoreMember } from '../stores/entities/store-member.entity';
import { StoresModule } from '../stores/stores.module';
import { User } from '../users/entities/user.entity';
import { GoogleAccount } from './entities/google-account.entity';
import { Meeting } from './entities/meeting.entity';
import { GoogleService } from './google.service';
import { GoogleAdminController, GoogleCallbackController, ReunionesController } from './reuniones.controller';
import { ReunionesService } from './reuniones.service';
import { StrategyTask } from '../estrategia/entities/strategy-task.entity';
import { ResumenIa } from './resumen-ia';
import { TranscripcionesService } from './transcripciones.service';

@Module({
    imports: [RedisModule, StoresModule, TypeOrmModule.forFeature([GoogleAccount, Meeting, StrategyTask, StoreMember, Store, StoreAssignment, User])],
    controllers: [ReunionesController, GoogleAdminController, GoogleCallbackController],
    providers: [GoogleService, ReunionesService, ResumenIa, TranscripcionesService],
})
export class ReunionesModule { }
