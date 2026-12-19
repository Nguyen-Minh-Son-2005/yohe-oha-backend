import {
  QuantitativeMetricType,
  TaskCheckType,
  TaskStatus,
  TaskType,
} from '../common/domain.enums';
import { shiftDateString } from '../common/time.utils';
import { getIsoWeekdayFromDateStr } from './schedule.planner';

export type WeeklyDayStatus =
  | 'COMPLETED'
  | 'PARTIAL'
  | 'TODAY_IN_PROGRESS'
  | 'MISSED'
  | 'FUTURE'
  | 'INACTIVE';

export interface WeeklyProgressRecord {
  progressDate: string; // YYYY-MM-DD
  completionRate: number;
}

export interface WeeklyTaskRecord {
  taskDate: string; // YYYY-MM-DD
  taskType: TaskType;
  status: TaskStatus;
  metadata?: Record<string, any> | null;
}

export interface WeeklyQuantRecord {
  taskDate: string; // YYYY-MM-DD
  metricType: QuantitativeMetricType;
  currentValue: number;
}

export interface WeeklyCheckLogRecord {
  checkType: TaskCheckType;
  taskDate: string; // YYYY-MM-DD
}

export interface WeeklyStatsInput {
  effectiveToday: string; // YYYY-MM-DD
  profileCreatedDate: string; // YYYY-MM-DD (biological date)
  progressRecords: WeeklyProgressRecord[];
  taskRecords: WeeklyTaskRecord[];
  quantitativeRecords: WeeklyQuantRecord[];
  checkLogs: WeeklyCheckLogRecord[];
}

export interface WeeklyDayStatResult {
  date: string;
  dayOfWeek: number; // 1 = Mon .. 7 = Sun
  dayLabel: string;
  status: WeeklyDayStatus;
  completionRate: number;
  requiredTasksTotal: number;
  requiredTasksCompleted: number;
  isStreakQualified: boolean;
}

export interface WeeklyDisciplineStatsResult {
  weekStartDate: string;
  weekEndDate: string;
  currentStreak: number;
  averageCompletionRate: number;
  onTimeCheckInRate: number;
  totalMainChecksInWeek: number;
  averageWaterMl: number;
  averageSteps: number;
  activeDaysCount: number;
  days: WeeklyDayStatResult[];
}

const DAY_LABELS: Record<number, string> = {
  1: 'T2',
  2: 'T3',
  3: 'T4',
  4: 'T5',
  5: 'T6',
  6: 'T7',
  7: 'CN',
};

const MAX_STREAK_LOOKBACK_DAYS = 30;

function isRequiredMainTask(task: WeeklyTaskRecord): boolean {
  if (task.taskType !== TaskType.MAIN) return false;
  return task.metadata?.isRequired !== false;
}

function evaluateSingleDay(
  date: string,
  progressMap: Map<string, WeeklyProgressRecord>,
  tasksByDate: Map<string, WeeklyTaskRecord[]>,
): {
  completionRate: number;
  requiredTotal: number;
  requiredCompleted: number;
  hasAnyCompletedMain: boolean;
  isStreakQualified: boolean;
} {
  const progress = progressMap.get(date);
  const completionRate = progress
    ? parseFloat(Number(progress.completionRate).toFixed(1))
    : 0;

  const dayTasks = tasksByDate.get(date) ?? [];
  const requiredTasks = dayTasks.filter(isRequiredMainTask);
  const requiredTotal = requiredTasks.length;
  const requiredCompleted = requiredTasks.filter(
    (t) => t.status === TaskStatus.COMPLETED,
  ).length;
  const hasAnyCompletedMain = dayTasks.some(
    (t) => t.taskType === TaskType.MAIN && t.status === TaskStatus.COMPLETED,
  );

  // Method A (MVP-friendly streak):
  // All required MAIN tasks completed (accepts both 1x buffer and 2x exact).
  // Historical days missing daily_tasks rows fall back to completionRate >= 80.
  const isStreakQualified =
    requiredTotal > 0
      ? requiredCompleted === requiredTotal
      : Boolean(progress && completionRate >= 80);

  return {
    completionRate,
    requiredTotal,
    requiredCompleted,
    hasAnyCompletedMain,
    isStreakQualified,
  };
}

export function calculateWeeklyDisciplineStats(
  input: WeeklyStatsInput,
): WeeklyDisciplineStatsResult {
  const isoToday = getIsoWeekdayFromDateStr(input.effectiveToday);
  const weekStartDate = shiftDateString(input.effectiveToday, 1 - isoToday);
  const weekEndDate = shiftDateString(weekStartDate, 6);

  const progressMap = new Map<string, WeeklyProgressRecord>();
  for (const row of input.progressRecords) {
    progressMap.set(row.progressDate, row);
  }

  const tasksByDate = new Map<string, WeeklyTaskRecord[]>();
  for (const task of input.taskRecords) {
    const bucket = tasksByDate.get(task.taskDate) ?? [];
    bucket.push(task);
    tasksByDate.set(task.taskDate, bucket);
  }

  const waterByDate = new Map<string, number>();
  const stepsByDate = new Map<string, number>();
  for (const q of input.quantitativeRecords) {
    if (q.metricType === QuantitativeMetricType.WATER) {
      waterByDate.set(q.taskDate, q.currentValue);
    } else if (q.metricType === QuantitativeMetricType.STEPS) {
      stepsByDate.set(q.taskDate, q.currentValue);
    }
  }

  const days: WeeklyDayStatResult[] = [];
  let activeDaysCount = 0;
  let completionRateSum = 0;
  let waterSum = 0;
  let stepsSum = 0;

  for (let offset = 0; offset < 7; offset++) {
    const date = shiftDateString(weekStartDate, offset);
    const dayOfWeek = offset + 1;
    const dayLabel = DAY_LABELS[dayOfWeek] ?? `T${dayOfWeek}`;

    if (date > input.effectiveToday) {
      days.push({
        date,
        dayOfWeek,
        dayLabel,
        status: 'FUTURE',
        completionRate: 0,
        requiredTasksTotal: 0,
        requiredTasksCompleted: 0,
        isStreakQualified: false,
      });
      continue;
    }

    if (date < input.profileCreatedDate) {
      days.push({
        date,
        dayOfWeek,
        dayLabel,
        status: 'INACTIVE',
        completionRate: 0,
        requiredTasksTotal: 0,
        requiredTasksCompleted: 0,
        isStreakQualified: false,
      });
      continue;
    }

    const evalDay = evaluateSingleDay(date, progressMap, tasksByDate);
    let status: WeeklyDayStatus;
    if (evalDay.isStreakQualified) {
      status = 'COMPLETED';
    } else if (date === input.effectiveToday) {
      status = 'TODAY_IN_PROGRESS';
    } else if (evalDay.completionRate > 0 || evalDay.hasAnyCompletedMain) {
      status = 'PARTIAL';
    } else {
      status = 'MISSED';
    }

    activeDaysCount++;
    completionRateSum += evalDay.completionRate;
    waterSum += waterByDate.get(date) ?? 0;
    stepsSum += stepsByDate.get(date) ?? 0;

    days.push({
      date,
      dayOfWeek,
      dayLabel,
      status,
      completionRate: evalDay.completionRate,
      requiredTasksTotal: evalDay.requiredTotal,
      requiredTasksCompleted: evalDay.requiredCompleted,
      isStreakQualified: evalDay.isStreakQualified,
    });
  }

  // Compute currentStreak looking back up to 30 days (not before profileCreatedDate).
  // If today is not yet completed, start counting from yesterday so streak isn't lost in the morning.
  let currentStreak = 0;
  const todayEval = evaluateSingleDay(
    input.effectiveToday,
    progressMap,
    tasksByDate,
  );
  const startOffset = todayEval.isStreakQualified ? 0 : -1;

  for (let i = 0; i < MAX_STREAK_LOOKBACK_DAYS; i++) {
    const checkDate = shiftDateString(input.effectiveToday, startOffset - i);
    if (checkDate < input.profileCreatedDate) {
      break;
    }
    const dayEval = evaluateSingleDay(checkDate, progressMap, tasksByDate);
    if (dayEval.isStreakQualified) {
      currentStreak++;
    } else {
      break;
    }
  }

  // On-time (x2 EXACT_WINDOW) rate across MAIN task check-ins in current ISO week
  const weekMainLogs = input.checkLogs.filter(
    (log) =>
      log.checkType !== TaskCheckType.MINI_EVENT &&
      log.taskDate >= weekStartDate &&
      log.taskDate <= input.effectiveToday,
  );
  const totalMainChecksInWeek = weekMainLogs.length;
  const exactCount = weekMainLogs.filter(
    (log) => log.checkType === TaskCheckType.EXACT_WINDOW,
  ).length;
  const onTimeCheckInRate =
    totalMainChecksInWeek > 0
      ? Math.round((exactCount / totalMainChecksInWeek) * 100)
      : 0;

  return {
    weekStartDate,
    weekEndDate,
    currentStreak,
    averageCompletionRate:
      activeDaysCount > 0
        ? parseFloat((completionRateSum / activeDaysCount).toFixed(1))
        : 0,
    onTimeCheckInRate,
    totalMainChecksInWeek,
    averageWaterMl:
      activeDaysCount > 0 ? Math.round(waterSum / activeDaysCount) : 0,
    averageSteps:
      activeDaysCount > 0 ? Math.round(stepsSum / activeDaysCount) : 0,
    activeDaysCount,
    days,
  };
}
