import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DailyTask } from '../../entities/daily-task.entity';
import { TaskCheckLog } from '../../entities/task-check-log.entity';
import { QuantitativeTask } from '../../entities/quantitative-task.entity';
import { QuantitativeLog } from '../../entities/quantitative-log.entity';
import { DailyProgress } from '../../entities/daily-progress.entity';
import { SystemMessage } from '../../entities/system-message.entity';
import { SystemConfig } from '../../entities/system-config.entity';
import { UserProfile } from '../../entities/user-profile.entity';
import { TaskInitModule } from '../task-init/task-init.module';
import { DashboardService } from './dashboard.service';
import { DashboardController } from './dashboard.controller';
import { ProgressService } from './services/progress.service';
import { MotivationalMessageService } from './services/motivational-message.service';
import { TaskActionService } from './services/task-action.service';
import { QuantitativeService } from './services/quantitative.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      DailyTask,
      TaskCheckLog,
      QuantitativeTask,
      QuantitativeLog,
      DailyProgress,
      SystemMessage,
      SystemConfig,
      UserProfile,
    ]),
    TaskInitModule,
  ],
  controllers: [DashboardController],
  providers: [
    DashboardService,
    ProgressService,
    MotivationalMessageService,
    TaskActionService,
    QuantitativeService,
  ],
  exports: [
    DashboardService,
    ProgressService,
    TaskActionService,
    QuantitativeService,
  ],
})
export class DashboardModule {}
