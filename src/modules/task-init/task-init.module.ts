import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DailyProgress } from '../../entities/daily-progress.entity';
import { DailyTask } from '../../entities/daily-task.entity';
import { QuantitativeTask } from '../../entities/quantitative-task.entity';
import { SystemConfig } from '../../entities/system-config.entity';
import { TaskInitService } from './task-init.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      DailyTask,
      QuantitativeTask,
      DailyProgress,
      SystemConfig,
    ]),
  ],
  providers: [TaskInitService],
  exports: [TaskInitService],
})
export class TaskInitModule {}
