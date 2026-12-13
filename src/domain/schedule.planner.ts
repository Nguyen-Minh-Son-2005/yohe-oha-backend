import {
  QuantitativeMetricType,
  TaskCategory,
  TaskType,
} from '../common/domain.enums';
import {
  DEFAULT_DAY_BOUNDARY,
  addMinutesToTimeStr,
  toMinutes,
} from '../common/time.utils';

export interface PlannedTaskSpec {
  title: string;
  category: TaskCategory;
  taskType: TaskType;
  startTime: string;
  endTime: string;
  durationMinutes?: number;
  bufferMinutes: number;
  basePoints: number;
  metadata: Record<string, unknown>;
}

export interface PlannedQuantitativeSpec {
  metricType: QuantitativeMetricType;
  targetValue: number;
  unit: string;
  stepIncrement: number;
  maxPoints: number;
}

export interface DailyPlanInput {
  sleepTime?: string | null;
  currentTimeStr: string;
  dayBoundaryTime?: string;
  applyMidDayRule: boolean;
}

export interface QuantitativePlanInput {
  targetWaterMl: number;
  targetSteps: number;
  waterStepMl: number;
  stepsStepCount?: number;
}

export function computeSleepWindow(sleepTime?: string | null): {
  startTime: string;
  endTime: string;
} {
  const startTime = sleepTime || '22:30';
  return {
    startTime,
    endTime: addMinutesToTimeStr(startTime, 60),
  };
}

export function calculateQuantitativePoints(
  currentValue: number,
  targetValue: number,
  maxPoints: number,
): number {
  const ratio = targetValue > 0 ? Math.min(1, currentValue / targetValue) : 0;
  return Math.min(maxPoints, Math.round(maxPoints * ratio));
}

export function planQuantitativeTasks(
  input: QuantitativePlanInput,
): PlannedQuantitativeSpec[] {
  return [
    {
      metricType: QuantitativeMetricType.WATER,
      targetValue: input.targetWaterMl,
      unit: 'ml',
      stepIncrement: input.waterStepMl,
      maxPoints: 20,
    },
    {
      metricType: QuantitativeMetricType.STEPS,
      targetValue: input.targetSteps,
      unit: 'steps',
      stepIncrement: input.stepsStepCount ?? 500,
      maxPoints: 20,
    },
  ];
}

export function planDailyTasks(input: DailyPlanInput): PlannedTaskSpec[] {
  const sleepWindow = computeSleepWindow(input.sleepTime);

  const candidateTasks: PlannedTaskSpec[] = [
    {
      title: 'Bữa sáng lành mạnh',
      category: TaskCategory.MEAL,
      taskType: TaskType.MAIN,
      startTime: '07:00',
      endTime: '07:45',
      bufferMinutes: 30,
      basePoints: 10,
      metadata: { tip: 'Nên bổ sung đầy đủ đạm và tinh bột chuyển hóa chậm.' },
    },
    {
      title: 'Bữa trưa dinh dưỡng',
      category: TaskCategory.MEAL,
      taskType: TaskType.MAIN,
      startTime: '12:00',
      endTime: '12:45',
      bufferMinutes: 30,
      basePoints: 10,
      metadata: { tip: 'Ăn vừa đủ no để tránh buồn ngủ vào buổi chiều.' },
    },
    {
      title: 'Nghỉ trưa hồi phục',
      category: TaskCategory.REST,
      taskType: TaskType.MAIN,
      startTime: '12:45',
      endTime: '13:15',
      bufferMinutes: 15,
      basePoints: 10,
      metadata: { tip: 'Chợp mắt 15-20 phút giúp não bộ tươi tỉnh trở lại.' },
    },
    {
      title: 'Bữa tối thanh nhẹ',
      category: TaskCategory.MEAL,
      taskType: TaskType.MAIN,
      startTime: '19:00',
      endTime: '19:45',
      bufferMinutes: 30,
      basePoints: 10,
      metadata: { tip: 'Ăn nhiều rau xanh và ăn cách giờ ngủ ít nhất 2 tiếng.' },
    },
    {
      title: 'Chuẩn bị ngủ & Thả lỏng',
      category: TaskCategory.SLEEP,
      taskType: TaskType.MAIN,
      startTime: sleepWindow.startTime,
      endTime: sleepWindow.endTime,
      bufferMinutes: 30,
      basePoints: 10,
      metadata: { tip: 'Cất điện thoại trước khi lên giường 30 phút.' },
    },
    {
      title: 'Vươn vai và xoay khớp 5 nhịp',
      category: TaskCategory.EXERCISE,
      taskType: TaskType.MINI_EVENT,
      startTime: input.currentTimeStr,
      endTime: '23:59',
      durationMinutes: 15,
      bufferMinutes: 0,
      basePoints: 10,
      metadata: { tip: 'Đứng dậy hít thở sâu và kéo giãn cột sống.' },
    },
  ];

  if (!input.applyMidDayRule) {
    return candidateTasks;
  }

  const boundaryMins = toMinutes(
    input.dayBoundaryTime ?? DEFAULT_DAY_BOUNDARY,
  );
  const normalize = (mins: number) =>
    mins < boundaryMins ? mins + 1440 : mins;
  const currentNorm = normalize(toMinutes(input.currentTimeStr));

  return candidateTasks.filter((task) => {
    if (task.taskType === TaskType.MINI_EVENT) return true;
    return normalize(toMinutes(task.endTime)) >= currentNorm;
  });
}
