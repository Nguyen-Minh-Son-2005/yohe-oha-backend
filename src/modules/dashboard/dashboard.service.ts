import { Inject, Injectable, Optional } from '@nestjs/common';
import { CACHE_MANAGER, type Cache } from '@nestjs/cache-manager';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { DailyProgress } from '../../entities/daily-progress.entity';
import { DailyTask } from '../../entities/daily-task.entity';
import { QuantitativeTask } from '../../entities/quantitative-task.entity';
import { SystemConfig } from '../../entities/system-config.entity';
import { UserProfile } from '../../entities/user-profile.entity';
import { TaskInitService } from '../task-init/task-init.service';
import {
  CACHE_KEYS,
  CACHE_TTL_MS,
  getOrSetCache,
  loadCachedTimeConfigs,
} from '../../common/cache-keys';
import { TaskStatus, TaskType } from '../../common/domain.enums';
import {
  evaluateTimeWindow,
  getEffectiveDate,
  getZonedClock,
  normalizeMinutesForDayBoundary,
} from '../../common/time.utils';
import {
  SerializedTaskDto,
  TodayDashboardResponseDto,
  WeeklyPlanResponseDto,
  serializeQuantTask,
  serializeTask,
} from './dto/dashboard-response.dto';
import {
  planDailyTasks,
  planWeekSchedule,
} from '../../domain/schedule.planner';
import { computeProfileQuantitativeLimits } from '../../domain/health-metrics.calculator';
import { MotivationalMessageService } from './services/motivational-message.service';
import { ProgressService } from './services/progress.service';

@Injectable()
export class DashboardService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(DailyTask)
    private readonly taskRepository: Repository<DailyTask>,
    @InjectRepository(QuantitativeTask)
    private readonly quantTaskRepository: Repository<QuantitativeTask>,
    @InjectRepository(DailyProgress)
    private readonly progressRepository: Repository<DailyProgress>,
    @InjectRepository(SystemConfig)
    private readonly configRepository: Repository<SystemConfig>,
    @InjectRepository(UserProfile)
    private readonly profileRepository: Repository<UserProfile>,
    private readonly taskInitService: TaskInitService,
    private readonly progressService: ProgressService,
    private readonly messageService: MotivationalMessageService,
    @Optional()
    @Inject(CACHE_MANAGER)
    private readonly cacheManager?: Cache,
  ) {}

  async getTodayDashboard(userId: string): Promise<TodayDashboardResponseDto> {
    const now = new Date();
    const [profile, timeConfigs] = await Promise.all([
      getOrSetCache(
        this.cacheManager,
        CACHE_KEYS.profileByUser(userId),
        CACHE_TTL_MS.PROFILE,
        () => this.profileRepository.findOne({ where: { userId } }),
      ),
      loadCachedTimeConfigs(this.configRepository.manager, this.cacheManager),
    ]);
    const { dayBoundaryTime, defaultTimezone } = timeConfigs;

    const userTimezone = profile?.timezone || defaultTimezone;
    const clock = getZonedClock(now, userTimezone);
    const effectiveDate = getEffectiveDate(now, userTimezone, dayBoundaryTime);

    // Lazy generation on a new biological day (post 04:30) when profile exists
    if (profile) {
      const [taskCount, quantCount] = await Promise.all([
        this.taskRepository.count({ where: { userId, taskDate: effectiveDate } }),
        this.quantTaskRepository.count({
          where: { userId, taskDate: effectiveDate },
        }),
      ]);

      if (taskCount === 0 || quantCount === 0) {
        await this.dataSource.transaction(async (manager) => {
          await this.taskInitService.initializeTasksForDate(
            manager,
            userId,
            profile,
            effectiveDate,
            {
              applyMidDayRule: false,
              currentTimeStr: clock.timeStr,
              dayBoundaryTime,
            },
          );
        });
      }
    }

    const [quantitativeTasks, allTasks, progress, message] = await Promise.all([
      this.quantTaskRepository.find({
        where: { userId, taskDate: effectiveDate },
      }),
      this.taskRepository.find({
        where: { userId, taskDate: effectiveDate },
        order: { startTime: 'ASC' },
      }),
      this.progressRepository.findOne({
        where: { userId, progressDate: effectiveDate },
      }),
      this.messageService.getRandomMessage(clock, profile, dayBoundaryTime),
    ]);

    // Pure-read dynamic status evaluation in RAM (no DB writes during GET),
    // ordered chronologically across the 04:30 biological day boundary.
    const orderedTasks = [...allTasks].sort(
      (a, b) =>
        normalizeMinutesForDayBoundary(a.startTime, dayBoundaryTime) -
        normalizeMinutesForDayBoundary(b.startTime, dayBoundaryTime),
    );
    const mainTasks: SerializedTaskDto[] = [];
    const miniEvents: SerializedTaskDto[] = [];

    for (const task of orderedTasks) {
      if (task.taskType === TaskType.MINI_EVENT) {
        let remainingSeconds = 0;
        let computedStatus = task.status;

        if (task.status !== TaskStatus.COMPLETED && task.durationMinutes) {
          const createdAtMs = new Date(task.createdAt).getTime();
          const expireAtMs = createdAtMs + task.durationMinutes * 60 * 1000;
          remainingSeconds = Math.max(
            0,
            Math.floor((expireAtMs - now.getTime()) / 1000),
          );
          if (remainingSeconds === 0 && task.status === TaskStatus.UPCOMING) {
            computedStatus = TaskStatus.MISSED;
          }
        }

        miniEvents.push(serializeTask(task, computedStatus, remainingSeconds));
      } else {
        let computedStatus = task.status;
        if (
          task.status === TaskStatus.UPCOMING ||
          task.status === TaskStatus.ONGOING
        ) {
          computedStatus = evaluateTimeWindow(
            task,
            clock.timeStr,
            dayBoundaryTime,
          ).status;
        }
        mainTasks.push(serializeTask(task, computedStatus));
      }
    }

    const progressSummary = this.progressService.computeProgressSummary(
      progress,
      allTasks.filter((t) => t.taskType !== TaskType.MINI_EVENT),
      quantitativeTasks,
    );

    const scheduleMeta = profile
      ? planDailyTasks({
          wakeTime: profile.wakeTime,
          sleepTime: profile.sleepTime,
          workStartTime: profile.workStartTime,
          workEndTime: profile.workEndTime,
          targetDate: effectiveDate,
          healthMode: profile.healthMode,
          targetCalories: profile.targetCalories,
          preferences: profile.preferences,
          currentTimeStr: clock.timeStr,
          dayBoundaryTime,
          applyMidDayRule: false,
        })
      : null;

    const quantLimits = computeProfileQuantitativeLimits(profile);

    return {
      date: effectiveDate,
      currentTime: clock.timeStr,
      timezone: userTimezone,
      dayBoundaryTime,
      message,
      progress: progressSummary,
      quantitativeTasks: quantitativeTasks.map((q) =>
        serializeQuantTask(q, quantLimits),
      ),
      mainTasks,
      miniEvents,
      scheduleWarnings: scheduleMeta?.warnings ?? [],
      isWeekendSchedule: scheduleMeta?.isWeekendSchedule ?? false,
    };
  }

  async getWeeklyPlan(userId: string): Promise<WeeklyPlanResponseDto> {
    const now = new Date();
    const [profile, timeConfigs] = await Promise.all([
      getOrSetCache(
        this.cacheManager,
        CACHE_KEYS.profileByUser(userId),
        CACHE_TTL_MS.PROFILE,
        () => this.profileRepository.findOne({ where: { userId } }),
      ),
      loadCachedTimeConfigs(this.configRepository.manager, this.cacheManager),
    ]);
    const { dayBoundaryTime, defaultTimezone } = timeConfigs;
    const userTimezone = profile?.timezone || defaultTimezone;
    const clock = getZonedClock(now, userTimezone);
    const effectiveDate = getEffectiveDate(now, userTimezone, dayBoundaryTime);

    return planWeekSchedule(
      {
        wakeTime: profile?.wakeTime,
        sleepTime: profile?.sleepTime,
        workStartTime: profile?.workStartTime,
        workEndTime: profile?.workEndTime,
        healthMode: profile?.healthMode,
        targetCalories: profile?.targetCalories,
        preferences: profile?.preferences,
        currentTimeStr: clock.timeStr,
        dayBoundaryTime,
        applyMidDayRule: false,
      },
      effectiveDate,
    );
  }
}
