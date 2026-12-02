import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Store } from '../stores/entities/store.entity';
import { StoreAssignment } from '../stores/entities/store-assignment.entity';
import { StoreMember } from '../stores/entities/store-member.entity';
import { StoresModule } from '../stores/stores.module';
import { User } from '../users/entities/user.entity';
import { StrategyTask } from './entities/strategy-task.entity';
import { EstrategiaController, PortafolioController } from './estrategia.controller';
import { EstrategiaService } from './estrategia.service';
import { StrategyObjective } from './entities/strategy-objective.entity';
import { StrategyProject } from './entities/strategy-project.entity';
import { PlanController } from './plan.controller';
import { PlanService } from './plan.service';
import { StrategyRequest } from './entities/strategy-request.entity';
import { BandejaDeSolicitudesController, SolicitudesController } from './solicitudes.controller';
import { SolicitudesService } from './solicitudes.service';
import { ClientProfile } from '../admin/entities/client-profile.entity';
import { Meeting } from '../reuniones/entities/meeting.entity';
import { PortafolioService } from './portafolio.service';
import { MarketplaceOrder } from '../sync/entities/marketplace-order.entity';
import { ObjetivoIa } from './objetivo-ia';
import { SolicitudIa } from './solicitud-ia';
import { ResultadosEnVivo } from './resultados-en-vivo';
import { StrategyPost } from './entities/strategy-post.entity';
import { StrategyDocument } from './entities/strategy-document.entity';
import { StrategyHillPoint } from './entities/strategy-hill-point.entity';
import { CheckinsController } from './checkins.controller';
import { CheckinsService } from './checkins.service';
import { StrategyCheckin, StrategyCheckinAnswer } from './entities/strategy-checkin.entity';
import { EspacioController } from './espacio.controller';
import { EspacioService } from './espacio.service';

@Module({
    imports: [StoresModule, TypeOrmModule.forFeature([StrategyRequest, StrategyTask, StrategyObjective, StrategyProject, StrategyPost, StrategyDocument, StrategyCheckin, StrategyCheckinAnswer, StrategyHillPoint, Store, StoreAssignment, StoreMember, User, ClientProfile, Meeting, MarketplaceOrder])],
    controllers: [EstrategiaController, PortafolioController, PlanController, SolicitudesController, BandejaDeSolicitudesController, EspacioController, CheckinsController],
    providers: [EstrategiaService, EspacioService, CheckinsService, PlanService, SolicitudesService, PortafolioService, ResultadosEnVivo, ObjetivoIa, SolicitudIa],
})
export class EstrategiaModule { }
