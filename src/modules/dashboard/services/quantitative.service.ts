import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { QuantitativeLog } from '../../../entities/quantitative-log.entity';
import { QuantitativeTask } from '../../../entities/quantitative-task.entity';
import { calculateQuantitativePoints } from '../../../domain/schedule.planner';
import {
  IncrementQuantitativeResponseDto,
  serializeQuantTask,
} from '../dto/dashboard-response.dto';
import { ProgressService } from './progress.service';

@Injectable()
export class QuantitativeService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly progressService: ProgressService,
  ) {}

  async incrementQuantitative(
    userId: string,
    taskId: string,
    customAmount?: number,
    clientEventId?: string,
  ): Promise<IncrementQuantitativeResponseDto> {
    return this.dataSource.transaction(async (manager) => {
      const task = await manager
        .createQueryBuilder(QuantitativeTask, 'qtask')
        .setLock('pessimistic_write')
        .where('qtask.id = :taskId AND qtask.userId = :userId', {
          taskId,
          userId,
        })
        .getOne();

      if (!task) {
        throw new NotFoundException('Không tìm thấy nhiệm vụ định lượng');
      }

      if (clientEventId) {
        const existingLog = await manager.findOne(QuantitativeLog, {
          where: { clientEventId, userId },
        });
        if (existingLog) {
          const updatedProgress =
            await this.progressService.computeProgressInTx(
              manager,
              userId,
              task.taskDate,
            );
          return {
            message: 'Lượt cập nhật này đã được ghi nhận trước đó',
            task: serializeQuantTask(task),
            pointsDiff: 0,
            alreadyProcessed: true,
            updatedProgress,
          };
        }
      }

      const increment =
        customAmount && customAmount > 0 ? customAmount : task.stepIncrement;
      task.currentValue += increment;

      const newPointsEarned = calculateQuantitativePoints(
        task.currentValue,
        task.targetValue,
        task.maxPoints,
      );
      const pointsDiff = newPointsEarned - task.pointsEarned;
      task.pointsEarned = newPointsEarned;

      const savedTask = await manager.save(QuantitativeTask, task);

      const log = manager.create(QuantitativeLog, {
        quantitativeTaskId: task.id,
        userId,
        incrementValue: increment,
        clientEventId: clientEventId ?? null,
        loggedAt: new Date(),
      });
      await manager.save(QuantitativeLog, log);

      const progress = await this.progressService.lockOrCreateDailyProgress(
        manager,
        userId,
        task.taskDate,
      );
      if (pointsDiff > 0) {
        progress.quantitativePoints += pointsDiff;
      }

      const updatedProgress =
        await this.progressService.recomputeAndSaveProgress(manager, progress);

      return {
        message: `Đã ghi nhận +${increment} ${task.unit}`,
        task: serializeQuantTask(savedTask),
        pointsDiff,
        alreadyProcessed: false,
        updatedProgress,
      };
    });
  }
}
