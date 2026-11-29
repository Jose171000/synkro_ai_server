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

@Module({
    imports: [StoresModule, TypeOrmModule.forFeature([StrategyTask, StrategyObjective, StrategyProject, Store, StoreAssignment, StoreMember, User])],
    controllers: [EstrategiaController, PortafolioController, PlanController],
    providers: [EstrategiaService, PlanService],
})
export class EstrategiaModule { }
