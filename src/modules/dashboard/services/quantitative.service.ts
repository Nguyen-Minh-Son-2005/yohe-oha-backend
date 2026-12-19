import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { QuantitativeLog } from '../../../entities/quantitative-log.entity';
import { QuantitativeTask } from '../../../entities/quantitative-task.entity';
import { UserProfile } from '../../../entities/user-profile.entity';
import { QuantitativeMetricType } from '../../../common/domain.enums';
import { computeProfileQuantitativeLimits } from '../../../domain/health-metrics.calculator';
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

      const profile = await manager.findOne(UserProfile, { where: { userId } });
      const limits = computeProfileQuantitativeLimits(profile, {
        targetWaterMl:
          task.metricType === QuantitativeMetricType.WATER
            ? task.targetValue
            : undefined,
        targetSteps:
          task.metricType === QuantitativeMetricType.STEPS
            ? task.targetValue
            : undefined,
      });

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
            task: serializeQuantTask(task, limits),
            pointsDiff: 0,
            alreadyProcessed: true,
            updatedProgress,
            warningCode: null,
            warningTitle: null,
            warningMessage: null,
          };
        }
      }

      const increment =
        customAmount && customAmount > 0 ? customAmount : task.stepIncrement;
      const nextValue = task.currentValue + increment;

      if (task.metricType === QuantitativeMetricType.WATER) {
        if (task.currentValue >= limits.waterMaxMl) {
          throw new BadRequestException(
            `Bạn đã đạt giới hạn nước an toàn tối đa hôm nay (${limits.waterMaxMl} ml theo thể trạng của bạn). Uống quá nhiều nước có thể gây loãng natri máu và quá tải thận — hãy ngừng bổ sung thêm hôm nay!`,
          );
        }
        if (nextValue > limits.waterMaxMl) {
          throw new BadRequestException(
            `Nếu thêm +${increment} ml sẽ vượt mức nước an toàn tối đa hôm nay (${limits.waterMaxMl} ml theo thể trạng của bạn). Vui lòng dừng uống thêm để bảo vệ sức khỏe!`,
          );
        }
      } else if (task.metricType === QuantitativeMetricType.STEPS) {
        if (nextValue > limits.stepsHardMax) {
          throw new BadRequestException(
            `Số bước hôm nay đã chạm giới hạn an toàn tối đa (${limits.stepsHardMax} bước theo thể trạng của bạn). Hãy dừng vận động và nghỉ ngơi hoàn toàn để tránh quá sức hoặc chấn thương!`,
          );
        }
      }

      task.currentValue = nextValue;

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

      let warningCode: string | null = null;
      let warningTitle: string | null = null;
      let warningMessage: string | null = null;

      if (
        task.metricType === QuantitativeMetricType.WATER &&
        savedTask.currentValue >= limits.waterMaxMl
      ) {
        warningCode = 'WATER_LIMIT_REACHED';
        warningTitle = 'Cảnh báo: Đã chạm mức nước tối đa';
        warningMessage = `Bạn đã uống ${savedTask.currentValue} ml và chạm mức an toàn tối đa hôm nay (${limits.waterMaxMl} ml theo thể trạng của bạn). Không nên uống thêm nước nữa để tránh quá tải cho cơ thể!`;
      } else if (
        task.metricType === QuantitativeMetricType.STEPS &&
        savedTask.currentValue >= limits.stepsRestWarningThreshold
      ) {
        warningCode = 'STEPS_REST_RECOMMENDED';
        warningTitle = 'Cảnh báo vận động cao — Nên nghỉ ngơi';
        warningMessage = `Bạn đã đi ${savedTask.currentValue} bước hôm nay, vượt ngưỡng khuyến nghị nghỉ ngơi (${limits.stepsRestWarningThreshold} bước theo thể trạng của bạn). Bạn nên tạm dừng đi bộ, uống ngụm nước nhỏ và dành thời gian nghỉ ngơi!`;
      }

      return {
        message: `Đã ghi nhận +${increment} ${task.unit}`,
        task: serializeQuantTask(savedTask, limits),
        pointsDiff,
        alreadyProcessed: false,
        updatedProgress,
        warningCode,
        warningTitle,
        warningMessage,
      };
    });
  }
}
