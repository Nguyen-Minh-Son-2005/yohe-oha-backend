import {
  Injectable,
  Inject,
  Optional,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { CACHE_MANAGER, type Cache } from '@nestjs/cache-manager';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { DailyTask } from '../../entities/daily-task.entity';
import { TaskCheckLog } from '../../entities/task-check-log.entity';
import { QuantitativeTask } from '../../entities/quantitative-task.entity';
import { QuantitativeLog } from '../../entities/quantitative-log.entity';
import { DailyProgress } from '../../entities/daily-progress.entity';
import { SystemMessage } from '../../entities/system-message.entity';
import { SystemConfig } from '../../entities/system-config.entity';
import { UserProfile } from '../../entities/user-profile.entity';
import { TaskInitService } from '../task-init/task-init.service';
import {
  CACHE_KEYS,
  CACHE_TTL_MS,
  getOrSetCache,
  loadCachedTimeConfigs,
} from '../../common/cache-keys';
import {
  evaluateTimeWindow,
  getEffectiveDate,
  getZonedClock,
  resolveScheduleSlot,
  ZonedClock,
} from '../../common/time.utils';

export interface ProgressSummary {
  mainTaskPoints: number;
  quantitativePoints: number;
  eventVaultPoints: number;
  isVaultUnlocked: boolean;
  completionRate: number;
  totalPointsEarned: number;
  totalMaxPoints: number;
}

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
    @InjectRepository(SystemMessage)
    private readonly messageRepository: Repository<SystemMessage>,
    @InjectRepository(SystemConfig)
    private readonly configRepository: Repository<SystemConfig>,
    @InjectRepository(UserProfile)
    private readonly profileRepository: Repository<UserProfile>,
    private readonly taskInitService: TaskInitService,
    @Optional()
    @Inject(CACHE_MANAGER)
    private readonly cacheManager?: Cache,
  ) {}

  async getTodayDashboard(userId: string) {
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
      this.getRandomMessage(clock, profile, dayBoundaryTime),
    ]);

    // Pure-read dynamic status evaluation in RAM (no DB writes during GET)
    const mainTasks: Record<string, unknown>[] = [];
    const miniEvents: Record<string, unknown>[] = [];

    for (const task of allTasks) {
      if (task.taskType === 'MINI_EVENT') {
        let remainingSeconds = 0;
        let computedStatus = task.status;

        if (task.status !== 'COMPLETED' && task.durationMinutes) {
          const createdAtMs = new Date(task.createdAt).getTime();
          const expireAtMs = createdAtMs + task.durationMinutes * 60 * 1000;
          remainingSeconds = Math.max(
            0,
            Math.floor((expireAtMs - now.getTime()) / 1000),
          );
          if (remainingSeconds === 0 && task.status === 'UPCOMING') {
            computedStatus = 'MISSED';
          }
        }

        miniEvents.push(
          this.serializeTask(task, computedStatus, remainingSeconds),
        );
      } else {
        let computedStatus = task.status;
        if (task.status === 'UPCOMING' || task.status === 'ONGOING') {
          computedStatus = evaluateTimeWindow(
            task,
            clock.timeStr,
            dayBoundaryTime,
          ).status;
        }
        mainTasks.push(this.serializeTask(task, computedStatus));
      }
    }

    const progressSummary = this.computeProgressSummary(
      progress,
      allTasks.filter((t) => t.taskType !== 'MINI_EVENT'),
      quantitativeTasks,
    );

    return {
      date: effectiveDate,
      currentTime: clock.timeStr,
      timezone: userTimezone,
      dayBoundaryTime,
      message,
      progress: progressSummary,
      quantitativeTasks: quantitativeTasks.map((q) => this.serializeQuantTask(q)),
      mainTasks,
      miniEvents,
    };
  }

  async checkTask(
    userId: string,
    taskId: string,
    clientTimeStr?: string,
    clientEventId?: string,
  ) {
    return this.dataSource.transaction(async (manager) => {
      // Lock the target task first so concurrent retries with the same clientEventId serialize cleanly
      const task = await manager
        .createQueryBuilder(DailyTask, 'task')
        .setLock('pessimistic_write')
        .where('task.id = :taskId AND task.userId = :userId', {
          taskId,
          userId,
        })
        .getOne();

      if (!task) {
        throw new NotFoundException('Không tìm thấy nhiệm vụ');
      }

      if (clientEventId) {
        const existingLog = await manager.findOne(TaskCheckLog, {
          where: { clientEventId, userId },
        });
        if (existingLog) {
          const updatedProgress = await this.computeProgressInTx(
            manager,
            userId,
            task.taskDate,
          );
          return {
            message: 'Lượt check-in này đã được ghi nhận trước đó',
            pointsAwarded: existingLog.pointsAwarded,
            checkType: existingLog.checkType,
            isVaultUnlocked: updatedProgress.isVaultUnlocked,
            justUnlockedVault: false,
            vaultPointsReleased: 0,
            alreadyProcessed: true,
            task: this.serializeTask(task),
            updatedProgress,
          };
        }
      }

      if (task.status === 'COMPLETED') {
        throw new BadRequestException('Nhiệm vụ này đã được hoàn thành trước đó');
      }

      const profile = await manager.findOne(UserProfile, { where: { userId } });
      const { dayBoundaryTime, defaultTimezone } = await loadCachedTimeConfigs(
        manager,
        this.cacheManager,
      );
      const userTimezone = profile?.timezone || defaultTimezone;

      const serverNow = new Date();
      const clientTime = clientTimeStr ? new Date(clientTimeStr) : serverNow;
      const clock = getZonedClock(serverNow, userTimezone);

      const { inExactWindow, inBufferWindow, isTooEarly, isTooLate } =
        evaluateTimeWindow(task, clock.timeStr, dayBoundaryTime);

      if (isTooEarly) {
        throw new BadRequestException(
          `Chưa đến thời gian thực hiện nhiệm vụ này (Bắt đầu lúc ${task.startTime}, có thể check sớm trước ${task.bufferMinutes} phút)`,
        );
      }

      if (isTooLate || (!inExactWindow && !inBufferWindow)) {
        throw new BadRequestException(
          'Đã quá khung giờ thực hiện nhiệm vụ (kể cả thời gian biên), nhiệm vụ đã bị tính là bỏ lỡ',
        );
      }

      const multiplier = inExactWindow ? 2 : 1;
      const pointsAwarded = task.basePoints * multiplier;
      const checkType = inExactWindow ? 'EXACT_WINDOW' : 'BUFFER_WINDOW';

      task.status = 'COMPLETED';
      const savedTask = await manager.save(DailyTask, task);

      const log = manager.create(TaskCheckLog, {
        taskId: task.id,
        userId,
        checkedAt: serverNow,
        clientTime,
        pointsAwarded,
        checkType,
        clientEventId: clientEventId ?? null,
      });
      await manager.save(TaskCheckLog, log);

      const progress = await this.lockOrCreateDailyProgress(
        manager,
        userId,
        task.taskDate,
      );
      progress.mainTaskPoints += pointsAwarded;

      let justUnlockedVault = false;
      if (task.category === 'SLEEP' && !progress.isVaultUnlocked) {
        progress.isVaultUnlocked = true;
        justUnlockedVault = true;
      }

      const updatedProgress = await this.recomputeAndSaveProgress(
        manager,
        progress,
      );

      return {
        message: inExactWindow
          ? `Tuyệt vời! Bạn hoàn thành đúng khung giờ và nhận x2 điểm (+${pointsAwarded} điểm)!`
          : `Bạn đã hoàn thành nhiệm vụ (+${pointsAwarded} điểm). Hãy cố gắng check đúng giờ hơn nhé!`,
        pointsAwarded,
        checkType,
        isVaultUnlocked: updatedProgress.isVaultUnlocked,
        justUnlockedVault,
        vaultPointsReleased: justUnlockedVault
          ? updatedProgress.eventVaultPoints
          : 0,
        alreadyProcessed: false,
        task: this.serializeTask(savedTask),
        updatedProgress,
      };
    });
  }

  async incrementQuantitative(
    userId: string,
    taskId: string,
    customAmount?: number,
    clientEventId?: string,
  ) {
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
          const updatedProgress = await this.computeProgressInTx(
            manager,
            userId,
            task.taskDate,
          );
          return {
            message: 'Lượt cập nhật này đã được ghi nhận trước đó',
            task: this.serializeQuantTask(task),
            pointsDiff: 0,
            alreadyProcessed: true,
            updatedProgress,
          };
        }
      }

      const increment =
        customAmount && customAmount > 0 ? customAmount : task.stepIncrement;
      task.currentValue += increment;

      const ratio =
        task.targetValue > 0 ? Math.min(1, task.currentValue / task.targetValue) : 0;
      const newPointsEarned = Math.round(task.maxPoints * ratio);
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

      const progress = await this.lockOrCreateDailyProgress(
        manager,
        userId,
        task.taskDate,
      );
      if (pointsDiff > 0) {
        progress.quantitativePoints += pointsDiff;
      }

      const updatedProgress = await this.recomputeAndSaveProgress(
        manager,
        progress,
      );

      return {
        message: `Đã ghi nhận +${increment} ${task.unit}`,
        task: this.serializeQuantTask(savedTask),
        pointsDiff,
        alreadyProcessed: false,
        updatedProgress,
      };
    });
  }

  async completeMiniEvent(
    userId: string,
    taskId: string,
    clientTimeStr?: string,
    clientEventId?: string,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const task = await manager
        .createQueryBuilder(DailyTask, 'task')
        .setLock('pessimistic_write')
        .where(
          "task.id = :taskId AND task.userId = :userId AND task.taskType = 'MINI_EVENT'",
          { taskId, userId },
        )
        .getOne();

      if (!task) {
        throw new NotFoundException('Không tìm thấy nhiệm vụ mini event');
      }

      if (clientEventId) {
        const existingLog = await manager.findOne(TaskCheckLog, {
          where: { clientEventId, userId },
        });
        if (existingLog) {
          const updatedProgress = await this.computeProgressInTx(
            manager,
            userId,
            task.taskDate,
          );
          return {
            message: 'Mini event này đã được ghi nhận trước đó',
            pointsAwarded: existingLog.pointsAwarded,
            eventVaultPoints: updatedProgress.eventVaultPoints,
            isVaultUnlocked: updatedProgress.isVaultUnlocked,
            alreadyProcessed: true,
            task: this.serializeTask(task, task.status, 0),
            updatedProgress,
          };
        }
      }

      if (task.status === 'COMPLETED') {
        throw new BadRequestException('Mini event này đã được hoàn thành');
      }

      const serverNow = new Date();
      const isExpired =
        task.status === 'MISSED' ||
        (task.durationMinutes != null &&
          serverNow.getTime() >
            new Date(task.createdAt).getTime() + task.durationMinutes * 60 * 1000);

      if (isExpired) {
        throw new BadRequestException('Mini event đã hết thời gian thực hiện');
      }

      task.status = 'COMPLETED';
      const savedTask = await manager.save(DailyTask, task);

      const pointsAwarded = task.basePoints;
      const clientTime = clientTimeStr ? new Date(clientTimeStr) : serverNow;

      const log = manager.create(TaskCheckLog, {
        taskId: task.id,
        userId,
        checkedAt: serverNow,
        clientTime,
        pointsAwarded,
        checkType: 'MINI_EVENT',
        clientEventId: clientEventId ?? null,
      });
      await manager.save(TaskCheckLog, log);

      const progress = await this.lockOrCreateDailyProgress(
        manager,
        userId,
        task.taskDate,
      );
      progress.eventVaultPoints += pointsAwarded;

      const updatedProgress = await this.recomputeAndSaveProgress(
        manager,
        progress,
      );

      return {
        message: `Hoàn thành mini event! +${pointsAwarded} điểm đã được cất vào Rương kho báu, sẽ nổ hũ sau khi check task Đi ngủ!`,
        pointsAwarded,
        eventVaultPoints: updatedProgress.eventVaultPoints,
        isVaultUnlocked: updatedProgress.isVaultUnlocked,
        alreadyProcessed: false,
        task: this.serializeTask(savedTask, savedTask.status, 0),
        updatedProgress,
      };
    });
  }

  private async lockOrCreateDailyProgress(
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
      .where('progress.userId = :userId AND progress.progressDate = :progressDate', {
        userId,
        progressDate,
      })
      .getOne();

    if (!locked) {
      throw new NotFoundException('Không thể khởi tạo tiến độ ngày');
    }
    return locked;
  }

  private async recomputeAndSaveProgress(
    manager: EntityManager,
    progress: DailyProgress,
  ): Promise<ProgressSummary> {
    const [mainTasks, quantTasks] = await Promise.all([
      manager.find(DailyTask, {
        where: { userId: progress.userId, taskDate: progress.progressDate, taskType: 'MAIN' },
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

  private async computeProgressInTx(
    manager: EntityManager,
    userId: string,
    targetDate: string,
  ): Promise<ProgressSummary> {
    const [progress, mainTasks, quantTasks] = await Promise.all([
      manager.findOne(DailyProgress, {
        where: { userId, progressDate: targetDate },
      }),
      manager.find(DailyTask, {
        where: { userId, taskDate: targetDate, taskType: 'MAIN' },
      }),
      manager.find(QuantitativeTask, {
        where: { userId, taskDate: targetDate },
      }),
    ]);

    return this.computeProgressSummary(progress, mainTasks, quantTasks);
  }

  private computeProgressSummary(
    progress: DailyProgress | null,
    mainTasks: DailyTask[],
    quantitativeTasks: QuantitativeTask[],
  ): ProgressSummary {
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

  private serializeTask(
    task: DailyTask,
    overrideStatus?: string,
    remainingSeconds?: number,
  ) {
    return {
      id: task.id,
      userId: task.userId,
      taskDate: task.taskDate,
      title: task.title,
      category: task.category,
      taskType: task.taskType,
      startTime: task.startTime,
      endTime: task.endTime,
      durationMinutes: task.durationMinutes ?? null,
      bufferMinutes: task.bufferMinutes,
      basePoints: task.basePoints,
      status: overrideStatus ?? task.status,
      metadata: task.metadata,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      ...(remainingSeconds !== undefined ? { remainingSeconds } : {}),
    };
  }

  private serializeQuantTask(q: QuantitativeTask) {
    return {
      id: q.id,
      userId: q.userId,
      taskDate: q.taskDate,
      metricType: q.metricType,
      currentValue: q.currentValue,
      targetValue: q.targetValue,
      unit: q.unit,
      stepIncrement: q.stepIncrement,
      maxPoints: q.maxPoints,
      pointsEarned: q.pointsEarned,
      createdAt: q.createdAt,
      updatedAt: q.updatedAt,
      percentage:
        q.targetValue > 0
          ? Math.min(100, Math.round((q.currentValue / q.targetValue) * 100))
          : 0,
    };
  }

  private async getRandomMessage(
    clock: ZonedClock,
    profile: UserProfile | null,
    dayBoundaryTime: string,
  ) {
    const { slot, greeting } = resolveScheduleSlot(
      clock.timeStr,
      profile,
      dayBoundaryTime,
    );

    const lookupSlots =
      slot === 'EARLY_MORNING' ? ['EARLY_MORNING', 'MORNING', 'ALL'] : [slot, 'ALL'];

    const messages = await getOrSetCache(
      this.cacheManager,
      CACHE_KEYS.messagesBySlots(lookupSlots),
      CACHE_TTL_MS.MESSAGES,
      () =>
        this.messageRepository.find({
          where: lookupSlots.map((timeSlot) => ({ timeSlot, isActive: true })),
        }),
    );

    if (messages.length === 0) {
      return {
        greeting,
        content: `Bây giờ đã là ${clock.timeStr}, chúc bạn luôn duy trì lối sống lành mạnh!`,
        timeSlot: slot,
      };
    }

    const random = messages[Math.floor(Math.random() * messages.length)];
    const formattedContent = random.content.replace(
      /\{time\}|\{currentTime\}/g,
      clock.timeStr,
    );

    return {
      greeting,
      content: formattedContent,
      category: random.category,
      timeSlot: slot,
    };
  }
}
