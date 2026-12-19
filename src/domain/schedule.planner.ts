import {
  DEFAULT_WORK_DAYS,
  HealthMode,
  QuantitativeMetricType,
  TaskCategory,
  TaskType,
  UserPreferences,
} from '../common/domain.enums';
import {
  DEFAULT_DAY_BOUNDARY,
  addMinutesToTimeStr,
  normalizeMinutesForDayBoundary,
  shiftDateString,
} from '../common/time.utils';
import {
  CalorieSplit,
  CHRONIC_MEDICAL_WARNING,
  calculateCalorieSplit,
  resolveEffectiveHealthMode,
} from './health-metrics.calculator';
import {
  MiniEventTemplate,
  planDailyMiniEvents,
} from './mini-event.selector';

export interface PlannedTaskSpec {
  title: string;
  category: TaskCategory;
  taskType: TaskType;
  startTime: string;
  endTime: string;
  durationMinutes?: number;
  bufferMinutes: number;
  basePoints: number;
  metadata: {
    tip: string;
    caloriesHint?: number;
    isRequired: boolean;
    isWeekendSchedule?: boolean;
    slotReason?: string;
    [key: string]: unknown;
  };
}

export interface PlannedQuantitativeSpec {
  metricType: QuantitativeMetricType;
  targetValue: number;
  unit: string;
  stepIncrement: number;
  maxPoints: number;
}

export interface DailyPlanInput {
  wakeTime?: string | null;
  sleepTime?: string | null;
  workStartTime?: string | null;
  workEndTime?: string | null;
  workDays?: number[];
  targetDate?: string | null; // YYYY-MM-DD
  dayOfWeek?: number; // 1 = Mon .. 7 = Sun
  healthMode?: HealthMode | string | null;
  targetCalories?: number | null;
  preferences?: UserPreferences | Record<string, any> | null;
  currentTimeStr: string;
  dayBoundaryTime?: string;
  applyMidDayRule: boolean;
  miniEventCatalog?: MiniEventTemplate[];
  miniEventDurationMinutes?: number;
  miniEventRandomSeed?: string;
}

export interface DailyPlanResult {
  tasks: PlannedTaskSpec[];
  warnings: string[];
  isFeasible: boolean;
  isWeekendSchedule: boolean;
  effectiveHealthMode: HealthMode;
  calorieSplit: CalorieSplit;
}

export interface WeekPlanDay {
  date: string;
  dayOfWeek: number;
  dayLabel: string;
  isWeekendSchedule: boolean;
  isFeasible: boolean;
  calorieSplit: CalorieSplit;
  warnings: string[];
  tasks: PlannedTaskSpec[];
}

export interface WeekPlanResult {
  startDate: string;
  effectiveHealthMode: HealthMode;
  days: WeekPlanDay[];
  weeklyWarnings: string[];
}

export interface QuantitativePlanInput {
  targetWaterMl: number;
  targetSteps: number;
  waterStepMl: number;
  stepsStepCount?: number;
}

const DAY_LABELS_VI: Record<number, string> = {
  1: 'Thứ 2',
  2: 'Thứ 3',
  3: 'Thứ 4',
  4: 'Thứ 5',
  5: 'Thứ 6',
  6: 'Thứ 7',
  7: 'Chủ nhật',
};

export function normalizeUserPreferences(
  raw?: UserPreferences | Record<string, any> | null,
): Required<Omit<UserPreferences, 'dailyBudgetVnd' | 'chronicNote'>> & {
  dailyBudgetVnd: number | null;
  chronicNote: string | null;
} {
  const source = raw ?? {};
  const rawDays = Array.isArray(source.workDays) ? source.workDays : null;
  const workDays =
    rawDays !== null
      ? Array.from(
          new Set(
            rawDays
              .map((d) => Number(d))
              .filter((d) => Number.isInteger(d) && d >= 1 && d <= 7),
          ),
        ).sort((a, b) => a - b)
      : [...DEFAULT_WORK_DAYS];

  const allergies = Array.isArray(source.allergies)
    ? source.allergies
        .map((item) => String(item).trim())
        .filter((item) => item.length > 0)
        .slice(0, 15)
    : [];

  const budgetRaw = source.dailyBudgetVnd;
  const dailyBudgetVnd =
    typeof budgetRaw === 'number' && Number.isFinite(budgetRaw) && budgetRaw >= 0
      ? Math.round(budgetRaw)
      : null;

  return {
    workDays,
    dailyBudgetVnd,
    allergies,
    isVegetarian: Boolean(source.isVegetarian),
    canCook: source.canCook === undefined ? true : Boolean(source.canCook),
    hasChronicCondition: Boolean(source.hasChronicCondition),
    chronicNote:
      typeof source.chronicNote === 'string' && source.chronicNote.trim()
        ? source.chronicNote.trim()
        : null,
    skipLunchNap: Boolean(source.skipLunchNap),
  };
}

export function getIsoWeekdayFromDateStr(dateStr?: string | null): number {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return 1;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return utcDay === 0 ? 7 : utcDay;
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

function formatNormTime(normMins: number): string {
  const wrapped = ((normMins % 1440) + 1440) % 1440;
  return addMinutesToTimeStr('00:00', wrapped);
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function buildMealTip(
  mealRole: 'BREAKFAST' | 'LUNCH' | 'DINNER' | 'SNACK',
  mode: HealthMode,
  prefs: ReturnType<typeof normalizeUserPreferences>,
  isSunday: boolean,
  budgetRatio: number,
): string {
  const parts: string[] = [];

  if (mealRole === 'BREAKFAST') {
    parts.push(
      mode === HealthMode.GYM
        ? 'Ưu tiên đạm dễ hấp thu (trứng, ức gà, sữa) và tinh bột chậm.'
        : mode === HealthMode.WEIGHT_LOSS
          ? 'Bữa sáng giàu đạm và chất xơ giúp no lâu, hạn chế đồ ngọt.'
          : 'Khởi động ngày mới với tinh bột chuyển hóa chậm và đạm cân bằng.',
    );
  } else if (mealRole === 'LUNCH') {
    parts.push(
      mode === HealthMode.WEIGHT_LOSS
        ? 'Chia nửa đĩa là rau xanh, ưu tiên đạm nạc và giảm cơm trắng.'
        : mode === HealthMode.WEIGHT_GAIN
          ? 'Ăn đủ nhóm chất và bổ sung thêm chất béo tốt (bơ, dầu ô liu, hạt).'
          : 'Ăn vừa đủ no để giữ tỉnh táo cho buổi chiều.',
    );
  } else if (mealRole === 'DINNER') {
    parts.push(
      mode === HealthMode.WEIGHT_LOSS
        ? 'Bữa tối thanh nhẹ, ít tinh bột và ưu tiên rau luộc/hấp.'
        : mode === HealthMode.GYM
          ? 'Bổ sung đạm và rau xanh giúp phục hồi cơ bắp qua đêm.'
          : 'Ưu tiên món dễ tiêu và ăn cách giờ ngủ ít nhất 2.5 - 3 giờ.',
    );
  } else {
    parts.push('Bữa phụ giàu protein (sữa chua Hy Lạp, sữa hạt, chuối hoặc whey).');
  }

  if (prefs.isVegetarian) {
    parts.push('Chọn nguồn đạm chay như đậu hũ, nấm, đậu lăng.');
  }
  if (!prefs.canCook) {
    parts.push('Nếu ăn ngoài, ưu tiên món luộc/hấp, hạn chế nước sốt béo.');
  }
  if (prefs.allergies.length > 0) {
    parts.push(`Tránh dị ứng: ${prefs.allergies.join(', ')}.`);
  }
  if (prefs.dailyBudgetVnd && prefs.dailyBudgetVnd > 0 && budgetRatio > 0) {
    const mealBudget = Math.round((prefs.dailyBudgetVnd * budgetRatio) / 1000) * 1000;
    if (mealBudget > 0) {
      parts.push(`Gợi ý ngân sách ~${mealBudget.toLocaleString('vi-VN')}đ.`);
    }
  }
  if (isSunday && mealRole === 'LUNCH') {
    parts.push('Cuối tuần ăn chậm, thư giãn cùng gia đình.');
  }
  return parts.join(' ');
}

export function planDailyTasks(input: DailyPlanInput): DailyPlanResult {
  const dayBoundaryStr = input.dayBoundaryTime ?? DEFAULT_DAY_BOUNDARY;
  const norm = (timeStr: string) =>
    normalizeMinutesForDayBoundary(timeStr, dayBoundaryStr);

  const prefs = normalizeUserPreferences(input.preferences);
  if (input.workDays && input.workDays.length > 0) {
    prefs.workDays = normalizeUserPreferences({ workDays: input.workDays }).workDays;
  }

  const safety = resolveEffectiveHealthMode(
    input.healthMode,
    prefs.hasChronicCondition,
  );
  const effectiveMode = safety.effectiveHealthMode;

  const targetCalories = Math.max(1200, Math.round(input.targetCalories ?? 2000));
  const calorieSplit = calculateCalorieSplit(targetCalories, effectiveMode);

  const warnings: string[] = [];
  if (safety.medicalWarning) {
    warnings.push(safety.medicalWarning);
  }

  const isoWeekday = input.dayOfWeek ?? getIsoWeekdayFromDateStr(input.targetDate);
  const isSunday = isoWeekday === 7;
  const hasWorkRange = Boolean(input.workStartTime && input.workEndTime);
  let isWorkDay = hasWorkRange && prefs.workDays.includes(isoWeekday);
  const isWeekendSchedule = !isWorkDay;

  const wakeNorm = norm(input.wakeTime || '06:30');
  let sleepNorm = norm(input.sleepTime || '22:30');
  if (sleepNorm <= wakeNorm + 180) {
    sleepNorm = wakeNorm + 240;
    warnings.push('Giờ ngủ quá sát giờ thức dậy; hệ thống tạm giãn khung sinh hoạt tối thiểu.');
  }

  let workStartNorm = 0;
  let workEndNorm = 0;
  if (isWorkDay) {
    workStartNorm = norm(input.workStartTime!);
    workEndNorm = norm(input.workEndTime!);
    if (workEndNorm <= workStartNorm) {
      isWorkDay = false;
      warnings.push('Khung giờ làm việc không hợp lệ trên trục ngày sinh học nên tạm bỏ qua.');
    }
  }

  // 1. Breakfast (45m)
  const breakfastDur = 45;
  let breakfastStart = wakeNorm + 30;
  if (isWorkDay && breakfastStart + breakfastDur > workStartNorm && workStartNorm > wakeNorm) {
    if (workStartNorm - wakeNorm >= 55) {
      breakfastStart = Math.max(wakeNorm + 10, workStartNorm - breakfastDur);
    } else {
      breakfastStart = wakeNorm + 15;
      warnings.push(
        'Giờ thức dậy rất sát giờ làm việc; bạn nên chuẩn bị bữa sáng nhanh gọn từ tối hôm trước.',
      );
    }
  }
  breakfastStart = Math.max(wakeNorm, Math.min(breakfastStart, sleepNorm - 180));
  let breakfastEnd = Math.min(breakfastStart + breakfastDur, sleepNorm - 135);

  // 2. Lunch (45m)
  const lunchDur = 45;
  const noonNorm = norm('12:00');
  let lunchStart: number;
  if (isWorkDay && workStartNorm >= norm('12:30')) {
    // Afternoon/evening shift (e.g. 13:00-21:00): finish lunch cleanly before work
    lunchStart = Math.min(noonNorm, workStartNorm - lunchDur - 15);
  } else if (isWorkDay && workEndNorm <= norm('12:30')) {
    // Morning-only shift: lunch right after work
    lunchStart = Math.max(noonNorm, workEndNorm + 15);
  } else {
    lunchStart = Math.max(noonNorm, breakfastEnd + 150);
    lunchStart = Math.min(lunchStart, norm('13:30'));
  }
  lunchStart = Math.max(breakfastEnd + 60, Math.min(lunchStart, sleepNorm - 150));
  const lunchEnd = Math.min(lunchStart + lunchDur, sleepNorm - 105);

  // 3. Midday Rest / Nap (optional, 25m)
  let napStart: number | null = null;
  let napEnd: number | null = null;
  if (!prefs.skipLunchNap) {
    const candidateNapStart = lunchEnd;
    const maxGapBeforeWork =
      isWorkDay && workStartNorm > lunchEnd
        ? workStartNorm - lunchEnd
        : 999;
    if (maxGapBeforeWork >= 15 && candidateNapStart + 15 <= sleepNorm - 120) {
      const napDur = Math.min(25, maxGapBeforeWork, sleepNorm - 120 - candidateNapStart);
      if (napDur >= 15) {
        napStart = candidateNapStart;
        napEnd = candidateNapStart + napDur;
      }
    }
  }

  // 4. Initial Dinner (45m)
  const dinnerDur = 45;
  const baseDinnerPref =
    effectiveMode === HealthMode.WEIGHT_LOSS ? norm('18:15') : norm('18:45');
  const minDinnerAfterLunch = lunchEnd + 240;
  let dinnerStart = Math.max(baseDinnerPref, Math.min(minDinnerAfterLunch, norm('20:00')));
  if (isWorkDay && workEndNorm > norm('12:30')) {
    dinnerStart = Math.max(dinnerStart, workEndNorm + 20);
  }
  if (dinnerStart + dinnerDur > sleepNorm - 30) {
    // Extremely late shift: fit dinner safely before sleep boundary
    const afterWorkEarly = isWorkDay ? workEndNorm + 10 : dinnerStart;
    if (afterWorkEarly + dinnerDur <= sleepNorm - 30) {
      dinnerStart = afterWorkEarly;
    } else {
      dinnerStart = Math.max(lunchEnd + 180, sleepNorm - 75);
      warnings.push(
        'Lịch làm việc kết thúc quá sát giờ ngủ; bạn nên ăn tối nhẹ trước khi tan ca để tránh ăn muộn sát giờ ngủ.',
      );
    }
  }
  dinnerStart = Math.max(lunchEnd + 120, Math.min(dinnerStart, sleepNorm - dinnerDur));
  let dinnerEnd = Math.min(dinnerStart + dinnerDur, sleepNorm);

  // 5. Exercise slot search (must be outside sleep, outside work block, >=60m after meals, >=90m before sleep)
  const exerciseDuration = prefs.hasChronicCondition
    ? 30
    : effectiveMode === HealthMode.GYM
      ? 55
      : effectiveMode === HealthMode.WEIGHT_LOSS || isSunday
        ? 45
        : 35;

  const exerciseTitle = prefs.hasChronicCondition
    ? 'Đi bộ nhẹ nhàng & Thở điều hòa'
    : isSunday
      ? 'Vận động ngoài trời / Phục hồi cuối tuần'
      : effectiveMode === HealthMode.GYM
        ? 'Tập kháng lực / Gym tăng cơ'
        : effectiveMode === HealthMode.WEIGHT_LOSS
          ? 'Cardio / Đi bộ nhanh đốt mỡ'
          : 'Vận động thể chất / Giãn cơ';

  const isSlotValidForExercise = (
    slotStart: number,
    slotEnd: number,
    meals: Array<[number, number]>,
  ): boolean => {
    if (slotStart < wakeNorm + 15) return false;
    if (slotEnd > sleepNorm - 90) return false;
    if (isWorkDay && overlaps(slotStart, slotEnd, workStartNorm, workEndNorm)) {
      return false;
    }
    if (napStart !== null && napEnd !== null && overlaps(slotStart, slotEnd, napStart, napEnd)) {
      return false;
    }
    for (const [mStart, mEnd] of meals) {
      if (overlaps(slotStart, slotEnd, mStart, mEnd)) {
        return false;
      }
      // Cannot start exercise within 60 min after a main meal ends
      if (slotStart >= mEnd && slotStart < mEnd + 60) {
        return false;
      }
      // Leave at least 15m before next meal starts
      if (slotEnd <= mStart && mStart - slotEnd < 15) {
        return false;
      }
    }
    return true;
  };

  let exerciseStart: number | null = null;
  let exerciseEnd: number | null = null;
  let exerciseReason = '';

  const currentMeals = (): Array<[number, number]> => [
    [breakfastStart, breakfastEnd],
    [lunchStart, lunchEnd],
    [dinnerStart, dinnerEnd],
  ];

  // Candidate A: Workday afternoon right after work, shifting dinner slightly if dinner still >= 150m before sleep
  if (isWorkDay && workEndNorm >= norm('15:00')) {
    const s = workEndNorm + 15;
    const e = s + exerciseDuration;
    const shiftedDinnerStart = Math.max(dinnerStart, e + 20);
    const shiftedDinnerEnd = shiftedDinnerStart + dinnerDur;
    if (
      shiftedDinnerEnd <= sleepNorm - 150 &&
      isSlotValidForExercise(s, e, [
        [breakfastStart, breakfastEnd],
        [lunchStart, lunchEnd],
        [shiftedDinnerStart, shiftedDinnerEnd],
      ])
    ) {
      exerciseStart = s;
      exerciseEnd = e;
      dinnerStart = shiftedDinnerStart;
      dinnerEnd = shiftedDinnerEnd;
      exerciseReason = 'Khung chiều sau giờ làm, trước bữa tối';
    }
  }

  // Candidate B: Off-day / Sunday preferred morning or late afternoon slot
  if (exerciseStart === null && !isWorkDay) {
    const weekendMorning = Math.max(norm('08:30'), breakfastEnd + 60);
    const weekendAfternoon = Math.max(norm('16:00'), (napEnd ?? lunchEnd) + 90);
    for (const [s, reason] of [
      [weekendMorning, 'Buổi sáng cuối tuần thoáng đãng (sau ăn sáng >= 60 phút)'],
      [weekendAfternoon, 'Buổi chiều cuối tuần trước bữa tối'],
    ] as const) {
      const e = s + exerciseDuration;
      if (isSlotValidForExercise(s, e, currentMeals())) {
        exerciseStart = s;
        exerciseEnd = e;
        exerciseReason = reason;
        break;
      }
    }
  }

  // Candidate C: Morning before work (great for afternoon shifts or early risers)
  if (exerciseStart === null) {
    const afterBreakfast = breakfastEnd + 60;
    if (isSlotValidForExercise(afterBreakfast, afterBreakfast + exerciseDuration, currentMeals())) {
      exerciseStart = afterBreakfast;
      exerciseEnd = afterBreakfast + exerciseDuration;
      exerciseReason = 'Buổi sáng cách bữa sáng >= 60 phút, trước giờ làm';
    } else if (isWorkDay && workStartNorm - wakeNorm >= exerciseDuration + breakfastDur + 45) {
      // Early bird before breakfast
      const earlyS = wakeNorm + 20;
      const earlyE = earlyS + exerciseDuration;
      const shiftedBStart = earlyE + 15;
      const shiftedBEnd = shiftedBStart + breakfastDur;
      if (
        shiftedBEnd <= workStartNorm &&
        isSlotValidForExercise(earlyS, earlyE, [
          [shiftedBStart, shiftedBEnd],
          [lunchStart, lunchEnd],
          [dinnerStart, dinnerEnd],
        ])
      ) {
        exerciseStart = earlyS;
        exerciseEnd = earlyE;
        breakfastStart = shiftedBStart;
        breakfastEnd = shiftedBEnd;
        exerciseReason = 'Buổi sáng sớm trước ăn sáng & giờ làm';
      }
    }
  }

  // Candidate D: Evening post-dinner safe window (late sleepers, e.g. sleep 01:00)
  if (exerciseStart === null) {
    const postDinnerS = dinnerEnd + 60;
    const postDinnerE = postDinnerS + exerciseDuration;
    if (isSlotValidForExercise(postDinnerS, postDinnerE, currentMeals())) {
      exerciseStart = postDinnerS;
      exerciseEnd = postDinnerE;
      exerciseReason = 'Buổi tối cách sau ăn >= 60 phút và trước ngủ >= 90 phút';
    }
  }

  if (exerciseStart === null) {
    warnings.push(
      'Quỹ thời gian trống hôm nay quá kín để xếp lịch vận động an toàn (cách bữa ăn >= 60 phút và trước giờ ngủ >= 90 phút). Bạn có thể bù vào Chủ nhật.',
    );
  }

  // Dinner sleep spacing warning
  if (sleepNorm - dinnerEnd < 150) {
    warnings.push(
      'Bữa tối kết thúc cách giờ ngủ dưới 2.5 giờ; hãy ưu tiên khẩu phần nhẹ và dễ tiêu.',
    );
  }

  // 6. Optional GYM post-workout / afternoon snack (20m)
  let snackStart: number | null = null;
  let snackEnd: number | null = null;
  let extraDinnerCalories = 0;

  if (effectiveMode === HealthMode.GYM && calorieSplit.snack > 0) {
    const snackDur = 20;
    const candidates: Array<{ s: number; allowNudgeDinner: boolean }> = [];
    if (exerciseEnd !== null) {
      candidates.push({ s: exerciseEnd + 10, allowNudgeDinner: true });
    }
    candidates.push({
      s: Math.max(lunchEnd + 150, norm('15:30')),
      allowNudgeDinner: false,
    });

    for (const { s, allowNudgeDinner } of candidates) {
      const e = s + snackDur;
      const nudgedDinnerStart =
        allowNudgeDinner && e + 20 > dinnerStart ? e + 20 : dinnerStart;
      const nudgedDinnerEnd = nudgedDinnerStart + dinnerDur;
      if (allowNudgeDinner && nudgedDinnerEnd > sleepNorm - 150) {
        continue;
      }

      const fitsWork = !isWorkDay || !overlaps(s, e, workStartNorm, workEndNorm);
      const fitsMeals =
        !overlaps(s, e, breakfastStart, breakfastEnd) &&
        !overlaps(s, e, lunchStart, lunchEnd) &&
        !overlaps(s, e, nudgedDinnerStart, nudgedDinnerEnd);
      const fitsRest =
        napStart === null || napEnd === null || !overlaps(s, e, napStart, napEnd);
      const fitsExercise =
        exerciseStart === null || exerciseEnd === null || !overlaps(s, e, exerciseStart, exerciseEnd);
      const fitsDinnerGap =
        e + 20 <= nudgedDinnerStart || s >= nudgedDinnerEnd + 60;

      if (
        s >= wakeNorm &&
        e <= sleepNorm - 90 &&
        fitsWork &&
        fitsMeals &&
        fitsRest &&
        fitsExercise &&
        fitsDinnerGap
      ) {
        snackStart = s;
        snackEnd = e;
        dinnerStart = nudgedDinnerStart;
        dinnerEnd = nudgedDinnerEnd;
        break;
      }
    }

    if (snackStart === null) {
      extraDinnerCalories = calorieSplit.snack;
    }
  }

  const sleepWindow = computeSleepWindow(input.sleepTime);
  const tasks: PlannedTaskSpec[] = [
    {
      title: 'Bữa sáng lành mạnh',
      category: TaskCategory.MEAL,
      taskType: TaskType.MAIN,
      startTime: formatNormTime(breakfastStart),
      endTime: formatNormTime(breakfastEnd),
      bufferMinutes: 30,
      basePoints: 10,
      metadata: {
        tip: buildMealTip(
          'BREAKFAST',
          effectiveMode,
          prefs,
          isSunday,
          effectiveMode === HealthMode.GYM ? 0.25 : 0.3,
        ),
        caloriesHint: calorieSplit.breakfast,
        isRequired: true,
        isWeekendSchedule,
        slotReason: 'Sau khi thức dậy',
      },
    },
    {
      title: 'Bữa trưa dinh dưỡng',
      category: TaskCategory.MEAL,
      taskType: TaskType.MAIN,
      startTime: formatNormTime(lunchStart),
      endTime: formatNormTime(lunchEnd),
      bufferMinutes: 30,
      basePoints: 10,
      metadata: {
        tip: buildMealTip(
          'LUNCH',
          effectiveMode,
          prefs,
          isSunday,
          effectiveMode === HealthMode.GYM ? 0.35 : 0.4,
        ),
        caloriesHint: calorieSplit.lunch,
        isRequired: true,
        isWeekendSchedule,
        slotReason: isWorkDay ? 'Giờ nghỉ trưa hợp lý' : 'Bữa trưa cuối tuần',
      },
    },
  ];

  if (napStart !== null && napEnd !== null) {
    tasks.push({
      title: 'Nghỉ trưa hồi phục',
      category: TaskCategory.REST,
      taskType: TaskType.MAIN,
      startTime: formatNormTime(napStart),
      endTime: formatNormTime(napEnd),
      bufferMinutes: 15,
      basePoints: 10,
      metadata: {
        tip: 'Chợp mắt 15-25 phút giúp giảm căng thẳng và hồi phục tập trung.',
        isRequired: false,
        isWeekendSchedule,
        slotReason: 'Nghỉ ngắn sau bữa trưa',
      },
    });
  }

  if (exerciseStart !== null && exerciseEnd !== null) {
    tasks.push({
      title: exerciseTitle,
      category: TaskCategory.EXERCISE,
      taskType: TaskType.MAIN,
      startTime: formatNormTime(exerciseStart),
      endTime: formatNormTime(exerciseEnd),
      bufferMinutes: 15,
      basePoints: 10,
      metadata: {
        tip: prefs.hasChronicCondition
          ? 'Giữ cường độ nhẹ, dừng lại ngay nếu thấy mệt và tuân theo hướng dẫn bác sĩ.'
          : isSunday
            ? 'Tận dụng không gian thoáng đãng, tiếp xúc ánh nắng nhẹ để điều hòa nhịp sinh học.'
            : effectiveMode === HealthMode.GYM
              ? 'Khởi động kỹ khớp 5-10 phút trước khi vào bài tập chính.'
              : 'Duy trì nhịp thở đều, bổ sung nước từng ngụm nhỏ khi tập.',
        isRequired: false,
        isWeekendSchedule,
        slotReason: exerciseReason,
      },
    });
  }

  if (snackStart !== null && snackEnd !== null) {
    tasks.push({
      title: 'Bữa phụ phục hồi cơ (Protein)',
      category: TaskCategory.MEAL,
      taskType: TaskType.MAIN,
      startTime: formatNormTime(snackStart),
      endTime: formatNormTime(snackEnd),
      bufferMinutes: 15,
      basePoints: 5,
      metadata: {
        tip: buildMealTip('SNACK', effectiveMode, prefs, isSunday, 0.15),
        caloriesHint: calorieSplit.snack,
        isRequired: false,
        isWeekendSchedule,
        slotReason: 'Bữa phụ cho chế độ Gym',
      },
    });
  }

  tasks.push({
    title:
      effectiveMode === HealthMode.WEIGHT_LOSS
        ? 'Bữa tối thanh nhẹ ít tinh bột'
        : 'Bữa tối cân bằng',
    category: TaskCategory.MEAL,
    taskType: TaskType.MAIN,
    startTime: formatNormTime(dinnerStart),
    endTime: formatNormTime(dinnerEnd),
    bufferMinutes: 30,
    basePoints: 10,
    metadata: {
      tip: buildMealTip(
        'DINNER',
        effectiveMode,
        prefs,
        isSunday,
        effectiveMode === HealthMode.GYM ? 0.25 : 0.3,
      ),
      caloriesHint: calorieSplit.dinner + extraDinnerCalories,
      isRequired: true,
      isWeekendSchedule,
      slotReason: 'Cách giờ ngủ ưu tiên >= 2.5 giờ',
    },
  });

  tasks.push({
    title: 'Chuẩn bị ngủ & Thả lỏng',
    category: TaskCategory.SLEEP,
    taskType: TaskType.MAIN,
    startTime: sleepWindow.startTime,
    endTime: sleepWindow.endTime,
    bufferMinutes: 30,
    basePoints: 10,
    metadata: {
      tip: 'Giảm ánh sáng xanh và cất điện thoại 30 phút trước khi ngủ.',
      isRequired: true,
      isWeekendSchedule,
      slotReason: 'Đóng chu kỳ sinh học trong ngày',
    },
  });

  const plannedMiniEvents = planDailyMiniEvents({
    currentTimeStr: input.currentTimeStr,
    wakeTime: input.wakeTime,
    sleepTime: input.sleepTime,
    workStartTime: input.workStartTime,
    workEndTime: input.workEndTime,
    isWeekendSchedule,
    isWorkDay,
    dayBoundaryTime: dayBoundaryStr,
    existingMainTasks: tasks.map((t) => ({
      startTime: t.startTime,
      endTime: t.endTime,
    })),
    catalog: input.miniEventCatalog,
    defaultDurationMinutes: input.miniEventDurationMinutes,
    randomSeed: input.miniEventRandomSeed,
  });
  tasks.push(...plannedMiniEvents);

  // Sort MAIN tasks chronologically along biological day axis (04:30 -> 04:29+1)
  tasks.sort((a, b) => {
    if (a.taskType === TaskType.MINI_EVENT && b.taskType !== TaskType.MINI_EVENT) return 1;
    if (b.taskType === TaskType.MINI_EVENT && a.taskType !== TaskType.MINI_EVENT) return -1;
    return norm(a.startTime) - norm(b.startTime);
  });

  const currentNorm = norm(input.currentTimeStr);
  const filteredTasks = input.applyMidDayRule
    ? tasks.filter((task) => {
        if (task.taskType === TaskType.MINI_EVENT) return true;
        return norm(task.endTime) >= currentNorm;
      })
    : tasks;

  const isFeasible = !warnings.some(
    (w) => w !== CHRONIC_MEDICAL_WARNING,
  );

  return {
    tasks: filteredTasks,
    warnings,
    isFeasible,
    isWeekendSchedule,
    effectiveHealthMode: effectiveMode,
    calorieSplit,
  };
}

export function planWeekSchedule(
  baseInput: Omit<DailyPlanInput, 'targetDate' | 'dayOfWeek'>,
  startDateStr: string,
): WeekPlanResult {
  const days: WeekPlanDay[] = [];
  const weeklyWarningsSet = new Set<string>();
  let resolvedMode = HealthMode.HEALTHY_NEUTRAL;

  for (let offset = 0; offset < 7; offset++) {
    const date = shiftDateString(startDateStr, offset);
    const dayOfWeek = getIsoWeekdayFromDateStr(date);
    const plan = planDailyTasks({
      ...baseInput,
      targetDate: date,
      dayOfWeek,
      applyMidDayRule: offset === 0 ? baseInput.applyMidDayRule : false,
    });
    resolvedMode = plan.effectiveHealthMode;
    plan.warnings.forEach((w) => weeklyWarningsSet.add(w));
    days.push({
      date,
      dayOfWeek,
      dayLabel: DAY_LABELS_VI[dayOfWeek] ?? `Thứ ${dayOfWeek}`,
      isWeekendSchedule: plan.isWeekendSchedule,
      isFeasible: plan.isFeasible,
      calorieSplit: plan.calorieSplit,
      warnings: plan.warnings,
      tasks: plan.tasks.filter((t) => t.taskType === TaskType.MAIN),
    });
  }

  return {
    startDate: startDateStr,
    effectiveHealthMode: resolvedMode,
    days,
    weeklyWarnings: Array.from(weeklyWarningsSet),
  };
}
