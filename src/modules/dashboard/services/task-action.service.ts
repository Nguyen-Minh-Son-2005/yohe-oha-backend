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
import { TaskCheckLog } from '../../../entities/task-check-log.entity';
import { UserProfile } from '../../../entities/user-profile.entity';
import { loadCachedTimeConfigs } from '../../../common/cache-keys';
import {
  TaskCategory,
  TaskCheckType,
  TaskStatus,
  TaskType,
} from '../../../common/domain.enums';
import { evaluateTimeWindow, getZonedClock } from '../../../common/time.utils';
import { resolveCheckTimePolicy } from '../../../domain/check-time-policy';
import {
  CheckTaskResponseDto,
  CompleteMiniEventResponseDto,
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

      const isExpired =
        task.status === TaskStatus.MISSED ||
        (task.durationMinutes != null &&
          timePolicy.evaluationTime.getTime() >
            new Date(task.createdAt).getTime() + task.durationMinutes * 60 * 1000);

      if (isExpired) {
        throw new BadRequestException('Mini event đã hết thời gian thực hiện');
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
