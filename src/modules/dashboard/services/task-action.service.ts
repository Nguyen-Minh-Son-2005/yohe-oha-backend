import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CACHE_MANAGER, type Cache } from '@nestjs/cache-manager';
import { DataSource } from 'typeorm';
import { DailyTask } from '../../../entities/daily-task.entity';
import { SystemConfig } from '../../../entities/system-config.entity';
import { TaskCheckLog } from '../../../entities/task-check-log.entity';
import { UserProfile } from '../../../entities/user-profile.entity';
import { loadCachedTimeConfigs } from '../../../common/cache-keys';
import {
  DEFAULT_WORK_DAYS,
  TaskCategory,
  TaskCheckType,
  TaskStatus,
  TaskType,
} from '../../../common/domain.enums';
import { evaluateTimeWindow, getZonedClock } from '../../../common/time.utils';
import { resolveCheckTimePolicy } from '../../../domain/check-time-policy';
import {
  evaluateScheduledMiniEventStatus,
  pickPostCheckBonusMiniEvent,
  resolveMiniEventConfig,
} from '../../../domain/mini-event.selector';
import {
  getIsoWeekdayFromDateStr,
  normalizeUserPreferences,
} from '../../../domain/schedule.planner';
import {
  CheckTaskResponseDto,
  CompleteMiniEventResponseDto,
  SerializedTaskDto,
  serializeTask,
} from '../dto/dashboard-response.dto';
import { ProgressService } from './progress.service';

@Injectable()
export class TaskActionService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly progressService: ProgressService,
    @Optional()
    @Inject(CACHE_MANAGER)
    private readonly cacheManager?: Cache,
  ) {}

  async checkTask(
    userId: string,
    taskId: string,
    clientTimeStr?: string,
    clientEventId?: string,
  ): Promise<CheckTaskResponseDto> {
    return this.dataSource.transaction(async (manager) => {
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
          const updatedProgress =
            await this.progressService.computeProgressInTx(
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
            task: serializeTask(task),
            updatedProgress,
          };
        }
      }

      if (task.status === TaskStatus.COMPLETED) {
        throw new BadRequestException('Nhiệm vụ này đã được hoàn thành trước đó');
      }

      const profile = await manager.findOne(UserProfile, { where: { userId } });
      const { dayBoundaryTime, defaultTimezone } = await loadCachedTimeConfigs(
        manager,
        this.cacheManager,
      );
      const userTimezone = profile?.timezone || defaultTimezone;

      const serverNow = new Date();
      const timePolicy = resolveCheckTimePolicy({
        serverNow,
        clientTimeStr,
        taskDate: task.taskDate,
        userTimezone,
        dayBoundaryTime,
      });
      const clock = getZonedClock(timePolicy.evaluationTime, userTimezone);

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

      const qualifiesDouble = inExactWindow && timePolicy.allowDoublePoints;
      const multiplier = qualifiesDouble ? 2 : 1;
      const pointsAwarded = task.basePoints * multiplier;
      const checkType = qualifiesDouble
        ? TaskCheckType.EXACT_WINDOW
        : TaskCheckType.BUFFER_WINDOW;

      task.status = TaskStatus.COMPLETED;
      task.metadata = {
        ...task.metadata,
        lastCheckSync: {
          isOfflineSync: timePolicy.isOfflineSync,
          isClockSkewed: timePolicy.isClockSkewed,
          clockSkewSeconds: timePolicy.clockSkewSeconds,
        },
      };
      const savedTask = await manager.save(DailyTask, task);

      const log = manager.create(TaskCheckLog, {
        taskId: task.id,
        userId,
        checkedAt: serverNow,
        clientTime: timePolicy.clientTime,
        pointsAwarded,
        checkType,
        clientEventId: clientEventId ?? null,
      });
      await manager.save(TaskCheckLog, log);

      const progress = await this.progressService.lockOrCreateDailyProgress(
        manager,
        userId,
        task.taskDate,
      );
      progress.mainTaskPoints += pointsAwarded;

      let justUnlockedVault = false;
      if (task.category === TaskCategory.SLEEP && !progress.isVaultUnlocked) {
        progress.isVaultUnlocked = true;
        justUnlockedVault = true;
      }

      const updatedProgress =
        await this.progressService.recomputeAndSaveProgress(manager, progress);

      let spawnedMiniEventDto: SerializedTaskDto | null = null;
      if (
        task.category !== TaskCategory.SLEEP &&
        !timePolicy.isOfflineSync &&
        typeof manager.find === 'function'
      ) {
        const [configs, todayMiniEvents] = await Promise.all([
          manager.find(SystemConfig),
          manager.find(DailyTask, {
            where: {
              userId,
              taskDate: task.taskDate,
              taskType: TaskType.MINI_EVENT,
            },
          }),
        ]);
        const miniConfig = resolveMiniEventConfig(configs);
        const prefs = normalizeUserPreferences(profile?.preferences);
        const isoDay = getIsoWeekdayFromDateStr(task.taskDate);
        const workDays = prefs.workDays.length > 0 ? prefs.workDays : DEFAULT_WORK_DAYS;
        const isWorkDay =
          Boolean(profile?.workStartTime && profile?.workEndTime) &&
          workDays.includes(isoDay);

        const hasActiveMiniEvent = todayMiniEvents.some((ev) => {
          if (ev.status === TaskStatus.COMPLETED) return false;
          if (ev.metadata?.triggerMode === 'SCHEDULED_SLOT') {
            return (
              evaluateScheduledMiniEventStatus({
                startTime: ev.startTime,
                endTime: ev.endTime,
                status: ev.status,
                currentTimeStr: clock.timeStr,
                currentSecond: serverNow.getUTCSeconds(),
                dayBoundaryTime,
              }).status === TaskStatus.ONGOING
            );
          }
          if (!ev.durationMinutes) return false;
          const expireAt =
            new Date(ev.createdAt).getTime() + ev.durationMinutes * 60 * 1000;
          return expireAt > serverNow.getTime();
        });

        const bonusSpec = pickPostCheckBonusMiniEvent({
          currentTimeStr: clock.timeStr,
          wakeTime: profile?.wakeTime,
          sleepTime: profile?.sleepTime,
          workStartTime: profile?.workStartTime,
          workEndTime: profile?.workEndTime,
          isWeekendSchedule: !isWorkDay,
          isWorkDay,
          dayBoundaryTime,
          existingDailyMiniEventCount: todayMiniEvents.length,
          hasActiveMiniEvent,
          usedTemplateKeys: todayMiniEvents
            .map((ev) => String(ev.metadata?.templateKey ?? ''))
            .filter(Boolean),
          config: miniConfig,
        });

        if (bonusSpec) {
          const createdMini = manager.create(DailyTask, {
            userId,
            taskDate: task.taskDate,
            title: bonusSpec.title,
            category: bonusSpec.category,
            taskType: TaskType.MINI_EVENT,
            startTime: bonusSpec.startTime,
            endTime: bonusSpec.endTime,
            durationMinutes: bonusSpec.durationMinutes,
            bufferMinutes: bonusSpec.bufferMinutes,
            basePoints: bonusSpec.basePoints,
            status: TaskStatus.UPCOMING,
            metadata: bonusSpec.metadata,
          });
          const savedMini = await manager.save(DailyTask, createdMini);
          spawnedMiniEventDto = serializeTask(
            savedMini,
            TaskStatus.ONGOING,
            (savedMini.durationMinutes ?? miniConfig.defaultDurationMinutes) * 60,
          );
        }
      }

      return {
        message: qualifiesDouble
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
        isOfflineSync: timePolicy.isOfflineSync,
        isClockSkewed: timePolicy.isClockSkewed,
        clockSkewSeconds: timePolicy.clockSkewSeconds,
        task: serializeTask(savedTask),
        updatedProgress,
        spawnedMiniEvent: spawnedMiniEventDto,
      };
    });
  }

  async completeMiniEvent(
    userId: string,
    taskId: string,
    clientTimeStr?: string,
    clientEventId?: string,
  ): Promise<CompleteMiniEventResponseDto> {
    return this.dataSource.transaction(async (manager) => {
      const task = await manager
        .createQueryBuilder(DailyTask, 'task')
        .setLock('pessimistic_write')
        .where(
          'task.id = :taskId AND task.userId = :userId AND task.taskType = :taskType',
          { taskId, userId, taskType: TaskType.MINI_EVENT },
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
          const updatedProgress =
            await this.progressService.computeProgressInTx(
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
            task: serializeTask(task, task.status, 0),
            updatedProgress,
          };
        }
      }

      if (task.status === TaskStatus.COMPLETED) {
        throw new BadRequestException('Mini event này đã được hoàn thành');
      }

      const profile = await manager.findOne(UserProfile, { where: { userId } });
      const { dayBoundaryTime, defaultTimezone } = await loadCachedTimeConfigs(
        manager,
        this.cacheManager,
      );
      const userTimezone = profile?.timezone || defaultTimezone;

      const serverNow = new Date();
      const timePolicy = resolveCheckTimePolicy({
        serverNow,
        clientTimeStr,
        taskDate: task.taskDate,
        userTimezone,
        dayBoundaryTime,
      });

      const clock = getZonedClock(timePolicy.evaluationTime, userTimezone);
      if (task.metadata?.triggerMode === 'SCHEDULED_SLOT') {
        const evalResult = evaluateScheduledMiniEventStatus({
          startTime: task.startTime,
          endTime: task.endTime,
          status: task.status,
          currentTimeStr: clock.timeStr,
          currentSecond: timePolicy.evaluationTime.getUTCSeconds(),
          dayBoundaryTime,
        });
        if (evalResult.isBeforeStart) {
          throw new BadRequestException(
            `Chưa đến thời gian xuất hiện mini event này (Bắt đầu lúc ${task.startTime})`,
          );
        }
        if (evalResult.isExpired) {
          throw new BadRequestException('Mini event đã hết thời gian thực hiện');
        }
      } else {
        const isExpired =
          task.status === TaskStatus.MISSED ||
          (task.durationMinutes != null &&
            timePolicy.evaluationTime.getTime() >
              new Date(task.createdAt).getTime() +
                task.durationMinutes * 60 * 1000);

        if (isExpired) {
          throw new BadRequestException('Mini event đã hết thời gian thực hiện');
        }
      }

      task.status = TaskStatus.COMPLETED;
      task.metadata = {
        ...task.metadata,
        lastCheckSync: {
          isOfflineSync: timePolicy.isOfflineSync,
          isClockSkewed: timePolicy.isClockSkewed,
          clockSkewSeconds: timePolicy.clockSkewSeconds,
        },
      };
      const savedTask = await manager.save(DailyTask, task);

      const pointsAwarded = task.basePoints;

      const log = manager.create(TaskCheckLog, {
        taskId: task.id,
        userId,
        checkedAt: serverNow,
        clientTime: timePolicy.clientTime,
        pointsAwarded,
        checkType: TaskCheckType.MINI_EVENT,
        clientEventId: clientEventId ?? null,
      });
      await manager.save(TaskCheckLog, log);

      const progress = await this.progressService.lockOrCreateDailyProgress(
        manager,
        userId,
        task.taskDate,
      );
      progress.eventVaultPoints += pointsAwarded;

      const updatedProgress =
        await this.progressService.recomputeAndSaveProgress(manager, progress);

      return {
        message: `Hoàn thành mini event! +${pointsAwarded} điểm đã được cất vào Rương kho báu, sẽ nổ hũ sau khi check task Đi ngủ!`,
        pointsAwarded,
        eventVaultPoints: updatedProgress.eventVaultPoints,
        isVaultUnlocked: updatedProgress.isVaultUnlocked,
        alreadyProcessed: false,
        isOfflineSync: timePolicy.isOfflineSync,
        isClockSkewed: timePolicy.isClockSkewed,
        clockSkewSeconds: timePolicy.clockSkewSeconds,
        task: serializeTask(savedTask, savedTask.status, 0),
        updatedProgress,
      };
    });
  }
}
