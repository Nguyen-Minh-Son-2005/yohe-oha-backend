import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { DailyProgress } from '../../entities/daily-progress.entity';
import { DailyTask } from '../../entities/daily-task.entity';
import { QuantitativeTask } from '../../entities/quantitative-task.entity';
import { SystemConfig } from '../../entities/system-config.entity';
import { UserProfile } from '../../entities/user-profile.entity';
import {
  QuantitativeMetricType,
  TaskCategory,
  TaskStatus,
  TaskType,
} from '../../common/domain.enums';
import {
  calculateQuantitativePoints,
  computeSleepWindow,
  planDailyTasks,
  planQuantitativeTasks,
} from '../../domain/schedule.planner';

export interface InitializeTasksOptions {
  applyMidDayRule: boolean;
  currentTimeStr: string;
  dayBoundaryTime?: string;
  syncExistingOnUpdate?: boolean;
}

@Injectable()
export class TaskInitService {
  /**
   * Idempotently initialize daily tasks, quantitative tasks, and daily progress
   * for a given biological date using a transaction-scoped advisory lock.
   */
  async initializeTasksForDate(
    manager: EntityManager,
    userId: string,
    profile: UserProfile,
    targetDate: string,
    options: InitializeTasksOptions,
  ): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `${userId}:${targetDate}`,
    ]);

    const waterStepConfig = await manager.findOne(SystemConfig, {
      where: { configKey: 'water_step_ml' },
    });
    const waterStepMl = waterStepConfig
      ? parseInt(waterStepConfig.configValue, 10) || 200
      : 200;

    // 1. Quantitative tasks (unique on user_id, task_date, metric_type)
    const quantSpecs = planQuantitativeTasks({
      targetWaterMl: profile.targetWaterMl,
      targetSteps: profile.targetSteps,
      waterStepMl,
      stepsStepCount: 500,
    });
    await manager
      .createQueryBuilder()
      .insert()
      .into(QuantitativeTask)
      .values(
        quantSpecs.map((spec) => ({
          userId,
          taskDate: targetDate,
          metricType: spec.metricType,
          currentValue: 0,
          targetValue: spec.targetValue,
          unit: spec.unit,
          stepIncrement: spec.stepIncrement,
          maxPoints: spec.maxPoints,
          pointsEarned: 0,
        })),
      )
      .orIgnore()
      .execute();

    // 2. Daily tasks + mini event (guarded by transaction advisory lock)
    const existingTasksCount = await manager.count(DailyTask, {
      where: { userId, taskDate: targetDate },
    });

    if (existingTasksCount === 0) {
      const plannedTasks = planDailyTasks({
        sleepTime: profile.sleepTime,
        currentTimeStr: options.currentTimeStr,
        dayBoundaryTime: options.dayBoundaryTime,
        applyMidDayRule: options.applyMidDayRule,
      });

      const tasksToCreate = plannedTasks.map((t) =>
        manager.create(DailyTask, {
          userId,
          taskDate: targetDate,
          title: t.title,
          category: t.category,
          taskType: t.taskType,
          startTime: t.startTime,
          endTime: t.endTime,
          durationMinutes: t.durationMinutes ?? undefined,
          bufferMinutes: t.bufferMinutes,
          basePoints: t.basePoints,
          status: TaskStatus.UPCOMING,
          metadata: t.metadata,
        }),
      );

      await manager.save(DailyTask, tasksToCreate);
    } else if (options.syncExistingOnUpdate) {
      const sleepWindow = computeSleepWindow(profile.sleepTime);
      await this.syncExistingTargetsForDate(
        manager,
        userId,
        profile,
        targetDate,
        sleepWindow.startTime,
        sleepWindow.endTime,
      );
    }

    // 3. Daily progress (unique on user_id, progress_date)
    await manager
      .createQueryBuilder()
      .insert()
      .into(DailyProgress)
      .values({
        userId,
        progressDate: targetDate,
        mainTaskPoints: 0,
        quantitativePoints: 0,
        eventVaultPoints: 0,
        isVaultUnlocked: false,
        completionRate: 0,
      })
      .orIgnore()
      .execute();
  }

  private async syncExistingTargetsForDate(
    manager: EntityManager,
    userId: string,
    profile: UserProfile,
    targetDate: string,
    sleepStartTime: string,
    sleepEndTime: string,
  ): Promise<void> {
    const quantTasks = await manager.find(QuantitativeTask, {
      where: { userId, taskDate: targetDate },
    });

    let quantPointsChanged = false;
    for (const q of quantTasks) {
      const nextTarget =
        q.metricType === QuantitativeMetricType.WATER
          ? profile.targetWaterMl
          : q.metricType === QuantitativeMetricType.STEPS
            ? profile.targetSteps
            : q.targetValue;
      const nextPoints = calculateQuantitativePoints(
        q.currentValue,
        nextTarget,
        q.maxPoints,
      );

      if (q.targetValue !== nextTarget || q.pointsEarned !== nextPoints) {
        if (q.pointsEarned !== nextPoints) {
          quantPointsChanged = true;
        }
        q.targetValue = nextTarget;
        q.pointsEarned = nextPoints;
        await manager.save(QuantitativeTask, q);
      }
    }

    const sleepTask = await manager.findOne(DailyTask, {
      where: {
        userId,
        taskDate: targetDate,
        category: TaskCategory.SLEEP,
        taskType: TaskType.MAIN,
      },
    });
    if (
      sleepTask &&
      sleepTask.status !== TaskStatus.COMPLETED &&
      (sleepTask.startTime !== sleepStartTime ||
        sleepTask.endTime !== sleepEndTime)
    ) {
      sleepTask.startTime = sleepStartTime;
      sleepTask.endTime = sleepEndTime;
      await manager.save(DailyTask, sleepTask);
    }

    if (quantPointsChanged) {
      const progress = await manager.findOne(DailyProgress, {
        where: { userId, progressDate: targetDate },
      });
      if (progress) {
        const mainTasks = await manager.find(DailyTask, {
          where: { userId, taskDate: targetDate, taskType: TaskType.MAIN },
        });
        const newQuantPoints = quantTasks.reduce(
          (sum, q) => sum + q.pointsEarned,
          0,
        );
        const maxMainPoints = mainTasks.reduce(
          (sum, t) => sum + t.basePoints * 2,
          0,
        );
        const maxQuantPoints = quantTasks.reduce(
          (sum, q) => sum + q.maxPoints,
          0,
        );
        const totalMaxPoints = maxMainPoints + maxQuantPoints;
        const totalPointsEarned =
          progress.mainTaskPoints +
          newQuantPoints +
          (progress.isVaultUnlocked ? progress.eventVaultPoints : 0);

        progress.quantitativePoints = newQuantPoints;
        progress.completionRate =
          totalMaxPoints > 0
            ? parseFloat(((totalPointsEarned / totalMaxPoints) * 100).toFixed(1))
            : 0;
        await manager.save(DailyProgress, progress);
      }
    }
  }
}
