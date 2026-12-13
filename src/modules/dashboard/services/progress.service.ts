import { Injectable, NotFoundException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { DailyProgress } from '../../../entities/daily-progress.entity';
import { DailyTask } from '../../../entities/daily-task.entity';
import { QuantitativeTask } from '../../../entities/quantitative-task.entity';
import { TaskType } from '../../../common/domain.enums';
import { ProgressSummaryDto } from '../dto/dashboard-response.dto';

@Injectable()
export class ProgressService {
  async lockOrCreateDailyProgress(
    manager: EntityManager,
    userId: string,
    progressDate: string,
  ): Promise<DailyProgress> {
    await manager
      .createQueryBuilder()
      .insert()
      .into(DailyProgress)
      .values({
        userId,
        progressDate,
        mainTaskPoints: 0,
        quantitativePoints: 0,
        eventVaultPoints: 0,
        isVaultUnlocked: false,
        completionRate: 0,
      })
      .orIgnore()
      .execute();

    const locked = await manager
      .createQueryBuilder(DailyProgress, 'progress')
      .setLock('pessimistic_write')
      .where(
        'progress.userId = :userId AND progress.progressDate = :progressDate',
        { userId, progressDate },
      )
      .getOne();

    if (!locked) {
      throw new NotFoundException('Không thể khởi tạo tiến độ ngày');
    }
    return locked;
  }

  async recomputeAndSaveProgress(
    manager: EntityManager,
    progress: DailyProgress,
  ): Promise<ProgressSummaryDto> {
    const [mainTasks, quantTasks] = await Promise.all([
      manager.find(DailyTask, {
        where: {
          userId: progress.userId,
          taskDate: progress.progressDate,
          taskType: TaskType.MAIN,
        },
      }),
      manager.find(QuantitativeTask, {
        where: { userId: progress.userId, taskDate: progress.progressDate },
      }),
    ]);

    const summary = this.computeProgressSummary(progress, mainTasks, quantTasks);
    progress.completionRate = summary.completionRate;
    await manager.save(DailyProgress, progress);
    return summary;
  }

  async computeProgressInTx(
    manager: EntityManager,
    userId: string,
    targetDate: string,
  ): Promise<ProgressSummaryDto> {
    const [progress, mainTasks, quantTasks] = await Promise.all([
      manager.findOne(DailyProgress, {
        where: { userId, progressDate: targetDate },
      }),
      manager.find(DailyTask, {
        where: { userId, taskDate: targetDate, taskType: TaskType.MAIN },
      }),
      manager.find(QuantitativeTask, {
        where: { userId, taskDate: targetDate },
      }),
    ]);

    return this.computeProgressSummary(progress, mainTasks, quantTasks);
  }

  computeProgressSummary(
    progress: DailyProgress | null,
    mainTasks: DailyTask[],
    quantitativeTasks: QuantitativeTask[],
  ): ProgressSummaryDto {
    const mainTaskPoints = progress?.mainTaskPoints ?? 0;
    const quantitativePoints = progress?.quantitativePoints ?? 0;
    const eventVaultPoints = progress?.eventVaultPoints ?? 0;
    const isVaultUnlocked = progress?.isVaultUnlocked ?? false;

    const maxMainPoints = mainTasks.reduce(
      (sum, t) => sum + t.basePoints * 2,
      0,
    );
    const maxQuantPoints = quantitativeTasks.reduce(
      (sum, q) => sum + q.maxPoints,
      0,
    );
    const totalMaxPoints = maxMainPoints + maxQuantPoints;

    let totalPointsEarned = mainTaskPoints + quantitativePoints;
    if (isVaultUnlocked) {
      totalPointsEarned += eventVaultPoints;
    }

    const completionRate =
      totalMaxPoints > 0
        ? parseFloat(((totalPointsEarned / totalMaxPoints) * 100).toFixed(1))
        : 0;

    return {
      mainTaskPoints,
      quantitativePoints,
      eventVaultPoints,
      isVaultUnlocked,
      completionRate,
      totalPointsEarned,
      totalMaxPoints,
    };
  }
}
