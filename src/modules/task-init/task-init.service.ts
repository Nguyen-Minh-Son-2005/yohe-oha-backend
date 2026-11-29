import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { DailyProgress } from '../../entities/daily-progress.entity';
import { DailyTask } from '../../entities/daily-task.entity';
import { QuantitativeTask } from '../../entities/quantitative-task.entity';
import { SystemConfig } from '../../entities/system-config.entity';
import { UserProfile } from '../../entities/user-profile.entity';
import { DEFAULT_DAY_BOUNDARY, toMinutes } from '../../common/time.utils';

export interface InitializeTasksOptions {
  applyMidDayRule: boolean;
  currentTimeStr: string;
  dayBoundaryTime?: string;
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
    const waterStep = waterStepConfig
      ? parseInt(waterStepConfig.configValue, 10) || 200
      : 200;

    // 1. Quantitative tasks (unique on user_id, task_date, metric_type)
    await manager
      .createQueryBuilder()
      .insert()
      .into(QuantitativeTask)
      .values([
        {
          userId,
          taskDate: targetDate,
          metricType: 'WATER',
          currentValue: 0,
          targetValue: profile.targetWaterMl,
          unit: 'ml',
          stepIncrement: waterStep,
          maxPoints: 20,
          pointsEarned: 0,
        },
        {
          userId,
          taskDate: targetDate,
          metricType: 'STEPS',
          currentValue: 0,
          targetValue: profile.targetSteps,
          unit: 'steps',
          stepIncrement: 1000,
          maxPoints: 20,
          pointsEarned: 0,
        },
      ])
      .orIgnore()
      .execute();

    // 2. Daily tasks + mini event (guarded by transaction advisory lock)
    const existingTasksCount = await manager.count(DailyTask, {
      where: { userId, taskDate: targetDate },
    });

    if (existingTasksCount === 0) {
      const candidateTasks = [
        {
          title: 'Bữa sáng lành mạnh',
          category: 'MEAL',
          taskType: 'MAIN',
          startTime: '07:00',
          endTime: '07:45',
          bufferMinutes: 30,
          basePoints: 10,
          metadata: { tip: 'Nên bổ sung đầy đủ đạm và tinh bột chuyển hóa chậm.' },
        },
        {
          title: 'Bữa trưa dinh dưỡng',
          category: 'MEAL',
          taskType: 'MAIN',
          startTime: '12:00',
          endTime: '12:45',
          bufferMinutes: 30,
          basePoints: 10,
          metadata: { tip: 'Ăn vừa đủ no để tránh buồn ngủ vào buổi chiều.' },
        },
        {
          title: 'Nghỉ trưa hồi phục',
          category: 'REST',
          taskType: 'MAIN',
          startTime: '12:45',
          endTime: '13:15',
          bufferMinutes: 15,
          basePoints: 10,
          metadata: { tip: 'Chợp mắt 15-20 phút giúp não bộ tươi tỉnh trở lại.' },
        },
        {
          title: 'Bữa tối thanh nhẹ',
          category: 'MEAL',
          taskType: 'MAIN',
          startTime: '19:00',
          endTime: '19:45',
          bufferMinutes: 30,
          basePoints: 10,
          metadata: { tip: 'Ăn nhiều rau xanh và ăn cách giờ ngủ ít nhất 2 tiếng.' },
        },
        {
          title: 'Chuẩn bị ngủ & Thả lỏng',
          category: 'SLEEP',
          taskType: 'MAIN',
          startTime: profile.sleepTime || '22:30',
          endTime: '23:30',
          bufferMinutes: 30,
          basePoints: 10,
          metadata: { tip: 'Cất điện thoại trước khi lên giường 30 phút.' },
        },
        {
          title: 'Vươn vai và xoay khớp 5 nhịp',
          category: 'EXERCISE',
          taskType: 'MINI_EVENT',
          startTime: options.currentTimeStr,
          endTime: '23:59',
          durationMinutes: 15,
          bufferMinutes: 0,
          basePoints: 10,
          metadata: { tip: 'Đứng dậy hít thở sâu và kéo giãn cột sống.' },
        },
      ];

      const boundaryMins = toMinutes(
        options.dayBoundaryTime ?? DEFAULT_DAY_BOUNDARY,
      );
      const normalize = (mins: number) =>
        mins < boundaryMins ? mins + 1440 : mins;
      const currentNorm = normalize(toMinutes(options.currentTimeStr));

      const validTasks = options.applyMidDayRule
        ? candidateTasks.filter((task) => {
            if (task.taskType === 'MINI_EVENT') return true;
            return normalize(toMinutes(task.endTime)) >= currentNorm;
          })
        : candidateTasks;

      const tasksToCreate = validTasks.map((t) =>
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
          status: 'UPCOMING',
          metadata: t.metadata,
        }),
      );

      await manager.save(DailyTask, tasksToCreate);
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
}
