import {
  HealthMode,
  MessageCategory,
  MessageTimeSlot,
  QuantitativeMetricType,
  TaskCategory,
  TaskCheckType,
  TaskStatus,
  TaskType,
} from '../../../common/domain.enums';
import { WeekPlanDay } from '../../../domain/schedule.planner';
import {
  WeeklyDayStatResult,
  WeeklyDisciplineStatsResult,
} from '../../../domain/weekly-stats.calculator';
import { QuantitativeSafetyLimits } from '../../../domain/health-metrics.calculator';
import { DailyTask } from '../../../entities/daily-task.entity';
import { QuantitativeTask } from '../../../entities/quantitative-task.entity';

export interface ProgressSummaryDto {
  mainTaskPoints: number;
  quantitativePoints: number;
  eventVaultPoints: number;
  isVaultUnlocked: boolean;
  completionRate: number;
  totalPointsEarned: number;
  totalMaxPoints: number;
}

export interface SerializedTaskDto {
  id: string;
  userId: string;
  taskDate: string;
  title: string;
  category: TaskCategory;
  taskType: TaskType;
  startTime: string;
  endTime: string;
  durationMinutes: number | null;
  bufferMinutes: number;
  basePoints: number;
  status: TaskStatus;
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
  remainingSeconds?: number;
}

export interface SerializedQuantTaskDto {
  id: string;
  userId: string;
  taskDate: string;
  metricType: QuantitativeMetricType;
  currentValue: number;
  targetValue: number;
  unit: string;
  stepIncrement: number;
  maxPoints: number;
  pointsEarned: number;
  createdAt: Date;
  updatedAt: Date;
  percentage: number;
  softWarningThreshold?: number;
  maxSafeLimit?: number;
  safetyNote?: string;
}

export interface ContextualMessageDto {
  greeting: string;
  content: string;
  category?: MessageCategory;
  timeSlot: MessageTimeSlot;
}

export interface TodayDashboardResponseDto {
  date: string;
  currentTime: string;
  timezone: string;
  dayBoundaryTime: string;
  message: ContextualMessageDto;
  progress: ProgressSummaryDto;
  quantitativeTasks: SerializedQuantTaskDto[];
  mainTasks: SerializedTaskDto[];
  miniEvents: SerializedTaskDto[];
  scheduleWarnings?: string[];
  isWeekendSchedule?: boolean;
}

export interface WeeklyPlanResponseDto {
  startDate: string;
  effectiveHealthMode: HealthMode;
  days: WeekPlanDay[];
  weeklyWarnings: string[];
}

export type WeeklyDayStatDto = WeeklyDayStatResult;
export type WeeklyStatsResponseDto = WeeklyDisciplineStatsResult;

export interface CheckTaskResponseDto {
  message: string;
  pointsAwarded: number;
  checkType: TaskCheckType;
  isVaultUnlocked: boolean;
  justUnlockedVault: boolean;
  vaultPointsReleased: number;
  alreadyProcessed: boolean;
  isOfflineSync?: boolean;
  isClockSkewed?: boolean;
  clockSkewSeconds?: number;
  task: SerializedTaskDto;
  updatedProgress: ProgressSummaryDto;
  spawnedMiniEvent?: SerializedTaskDto | null;
}

export interface IncrementQuantitativeResponseDto {
  message: string;
  task: SerializedQuantTaskDto;
  pointsDiff: number;
  alreadyProcessed: boolean;
  updatedProgress: ProgressSummaryDto;
  warningCode?: string | null;
  warningTitle?: string | null;
  warningMessage?: string | null;
}

export interface CompleteMiniEventResponseDto {
  message: string;
  pointsAwarded: number;
  eventVaultPoints: number;
  isVaultUnlocked: boolean;
  alreadyProcessed: boolean;
  isOfflineSync?: boolean;
  isClockSkewed?: boolean;
  clockSkewSeconds?: number;
  task: SerializedTaskDto;
  updatedProgress: ProgressSummaryDto;
}

export function serializeTask(
  task: DailyTask,
  overrideStatus?: TaskStatus,
  remainingSeconds?: number,
): SerializedTaskDto {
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

export function serializeQuantTask(
  q: QuantitativeTask,
  limits?: QuantitativeSafetyLimits,
): SerializedQuantTaskDto {
  let safetyFields: Partial<SerializedQuantTaskDto> = {};
  if (limits) {
    if (q.metricType === QuantitativeMetricType.WATER) {
      safetyFields = {
        softWarningThreshold: limits.waterWarningThresholdMl,
        maxSafeLimit: limits.waterMaxMl,
        safetyNote: `Giới hạn an toàn: ${limits.waterMaxMl} ml/ngày`,
      };
    } else if (q.metricType === QuantitativeMetricType.STEPS) {
      safetyFields = {
        softWarningThreshold: limits.stepsRestWarningThreshold,
        maxSafeLimit: limits.stepsHardMax,
        safetyNote: `Ngưỡng nên nghỉ ngơi: ${limits.stepsRestWarningThreshold} bước/ngày`,
      };
    }
  }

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
    ...safetyFields,
  };
}
