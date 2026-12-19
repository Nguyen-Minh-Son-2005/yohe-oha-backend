import {
  ActivityLevel,
  BmiCategory,
  DEFAULT_WORK_DAYS,
  Gender,
  HealthMode,
  QuantitativeMetricType,
  TaskCategory,
  TaskCheckType,
  TaskStatus,
  TaskType,
} from '../src/common/domain.enums';
import {
  calculateHealthMetrics,
  calculateQuantitativeSafetyLimits,
  classifyBmiAsia,
  recommendHealthMode,
  resolveAgeFromProfileInput,
} from '../src/domain/health-metrics.calculator';
import {
  DailyPlanInput,
  DailyPlanResult,
  calculateQuantitativePoints,
  computeSleepWindow,
  getIsoWeekdayFromDateStr,
  planDailyTasks,
  planQuantitativeTasks,
  planWeekSchedule,
} from '../src/domain/schedule.planner';
import { normalizeMinutesForDayBoundary } from '../src/common/time.utils';
import { resolveCheckTimePolicy } from '../src/domain/check-time-policy';
import {
  DEFAULT_MINI_EVENT_CATALOG,
  evaluateScheduledMiniEventStatus,
  pickPostCheckBonusMiniEvent,
  planDailyMiniEvents,
  resolveMiniEventCatalog,
} from '../src/domain/mini-event.selector';
import { calculateWeeklyDisciplineStats } from '../src/domain/weekly-stats.calculator';

describe('Pure Domain Layer (HealthMetricsCalculator & SchedulePlanner)', () => {
  it('classifyBmiAsia should return all 5 WHO WPRO Asian levels', () => {
    expect(classifyBmiAsia(18.4).status).toBe(BmiCategory.UNDERWEIGHT);
    expect(classifyBmiAsia(18.5).status).toBe(BmiCategory.NORMAL);
    expect(classifyBmiAsia(22.9).status).toBe(BmiCategory.NORMAL);
    expect(classifyBmiAsia(23.0).status).toBe(BmiCategory.OVERWEIGHT);
    expect(classifyBmiAsia(25.0).status).toBe(BmiCategory.OBESE_I);
    expect(classifyBmiAsia(30.0).status).toBe(BmiCategory.OBESE_II);
  });

  it('resolveAgeFromProfileInput should validate birthDate against reference date and age bounds', () => {
    expect(
      resolveAgeFromProfileInput('2004-06-15', undefined, '2026-06-14'),
    ).toEqual({ ok: true, age: 21 });
    expect(
      resolveAgeFromProfileInput('2004-06-15', undefined, '2026-06-15'),
    ).toEqual({ ok: true, age: 22 });
    expect(
      resolveAgeFromProfileInput('2016-01-01', undefined, '2026-12-12').ok,
    ).toBe(false);
  });

  it('calculateHealthMetrics should calculate male bulking and female deficit safely', () => {
    const underweightMale = calculateHealthMetrics({
      age: 20,
      gender: Gender.MALE,
      heightCm: 175,
      weightKg: 52,
      activityLevel: ActivityLevel.MODERATE,
    });
    expect(underweightMale.bmiCategory).toBe(BmiCategory.UNDERWEIGHT);
    expect(underweightMale.targetCalories).toBe(underweightMale.tdee + 350);
    expect(underweightMale.targetWaterMl).toBe(1800);
    expect(underweightMale.targetSteps).toBe(10000);
  });

  it('planDailyTasks should apply mid-day rule while preserving MINI_EVENT and dynamic SLEEP window', () => {
    const plan = planDailyTasks({
      sleepTime: '00:30',
      currentTimeStr: '15:00',
      dayBoundaryTime: '04:30',
      applyMidDayRule: true,
    });
    const tasks = plan.tasks;

    const titles = tasks.map((t) => t.title);
    expect(titles).not.toContain('Bữa sáng lành mạnh');
    expect(titles).not.toContain('Bữa trưa dinh dưỡng');
    expect(titles.some((t) => t.includes('Bữa tối'))).toBe(true);
    expect(titles).toContain('Chuẩn bị ngủ & Thả lỏng');
    expect(tasks.some((t) => t.taskType === TaskType.MINI_EVENT)).toBe(true);

    const sleepTask = tasks.find((t) => t.category === TaskCategory.SLEEP);
    expect(sleepTask?.startTime).toBe('00:30');
    expect(sleepTask?.endTime).toBe('01:30');
    expect(computeSleepWindow(null)).toEqual({
      startTime: '22:30',
      endTime: '23:30',
    });
  });

  it('planQuantitativeTasks and calculateQuantitativePoints should use 500-step default and clamp points', () => {
    const qSpecs = planQuantitativeTasks({
      targetWaterMl: 2100,
      targetSteps: 8000,
      waterStepMl: 200,
    });
    const stepsSpec = qSpecs.find(
      (q) => q.metricType === QuantitativeMetricType.STEPS,
    );
    expect(stepsSpec?.stepIncrement).toBe(500);
    expect(calculateQuantitativePoints(4000, 2000, 20)).toBe(20);
    expect(calculateQuantitativePoints(1000, 2500, 20)).toBe(8);
  });

  it('resolveCheckTimePolicy should allow valid offline sync within taskDate while blocking future clock spoofing from x2', () => {
    const serverNow = new Date('2026-12-12T08:00:00.000Z'); // 15:00 ICT

    // Valid offline sync: checked at 12:15 ICT (2h45m earlier, same effectiveDate)
    const offlinePolicy = resolveCheckTimePolicy({
      serverNow,
      clientTimeStr: '2026-12-12T05:15:00.000Z',
      taskDate: '2026-12-12',
      userTimezone: 'Asia/Ho_Chi_Minh',
      dayBoundaryTime: '04:30',
    });
    expect(offlinePolicy.isOfflineSync).toBe(true);
    expect(offlinePolicy.isClockSkewed).toBe(false);
    expect(offlinePolicy.evaluationTime.toISOString()).toBe('2026-12-12T05:15:00.000Z');
    expect(offlinePolicy.allowDoublePoints).toBe(false); // >15m delay caps at 1x

    // Future spoofed clock (+30m ahead) -> skewed, falls back to serverNow & disallows x2
    const futureSpoof = resolveCheckTimePolicy({
      serverNow,
      clientTimeStr: '2026-12-12T08:30:00.000Z',
      taskDate: '2026-12-12',
      userTimezone: 'Asia/Ho_Chi_Minh',
      dayBoundaryTime: '04:30',
    });
    expect(futureSpoof.isOfflineSync).toBe(false);
    expect(futureSpoof.isClockSkewed).toBe(true);
    expect(futureSpoof.evaluationTime).toBe(serverNow);
    expect(futureSpoof.allowDoublePoints).toBe(false);
  });
});

function assertHardScheduleInvariants(
  plan: DailyPlanResult,
  input: DailyPlanInput,
) {
  const boundary = input.dayBoundaryTime ?? '04:30';
  const norm = (t: string) => normalizeMinutesForDayBoundary(t, boundary);
  const wakeNorm = norm(input.wakeTime || '06:30');
  const sleepNorm = norm(input.sleepTime || '22:30');

  const mainNonSleep = plan.tasks.filter(
    (t) => t.taskType === TaskType.MAIN && t.category !== TaskCategory.SLEEP,
  );
  const meals = mainNonSleep.filter(
    (t) => t.category === TaskCategory.MEAL && t.metadata.isRequired,
  );
  const exercises = mainNonSleep.filter(
    (t) => t.category === TaskCategory.EXERCISE,
  );

  // 1. Chronological order & zero overlap among MAIN tasks
  for (let i = 0; i < mainNonSleep.length; i++) {
    const task = mainNonSleep[i];
    const start = norm(task.startTime);
    const end = norm(task.endTime);

    expect(start).toBeGreaterThanOrEqual(wakeNorm);
    expect(end).toBeLessThanOrEqual(sleepNorm);
    expect(end).toBeGreaterThan(start);

    if (i > 0) {
      const prevEnd = norm(mainNonSleep[i - 1].endTime);
      expect(start).toBeGreaterThanOrEqual(prevEnd);
    }
  }

  // 2. Exercise invariants: outside work hours, >=60m after main meals, <= sleep - 90m
  const workDays =
    input.workDays ??
    (input.preferences?.workDays as number[] | undefined) ??
    DEFAULT_WORK_DAYS;
  const isoDay = input.dayOfWeek ?? getIsoWeekdayFromDateStr(input.targetDate);
  const isWorkDay =
    Boolean(input.workStartTime && input.workEndTime) &&
    workDays.includes(isoDay);
  const workStart = isWorkDay ? norm(input.workStartTime!) : 0;
  const workEnd = isWorkDay ? norm(input.workEndTime!) : 0;

  for (const ex of exercises) {
    const exStart = norm(ex.startTime);
    const exEnd = norm(ex.endTime);

    expect(exEnd).toBeLessThanOrEqual(sleepNorm - 90);
    if (isWorkDay) {
      expect(exEnd <= workStart || exStart >= workEnd).toBe(true);
    }
    for (const meal of meals) {
      const mStart = norm(meal.startTime);
      const mEnd = norm(meal.endTime);
      expect(exEnd <= mStart || exStart >= mEnd + 60).toBe(true);
    }
  }
}

describe('Chặng 1 — Personalized Schedule Planner Personas (13 scenarios)', () => {
  it('Persona 1: Nhân viên văn phòng chuẩn (T2-T7, HEALTHY_NEUTRAL)', () => {
    const metrics = calculateHealthMetrics({
      age: 26,
      gender: Gender.MALE,
      heightCm: 172,
      weightKg: 64,
      activityLevel: ActivityLevel.LIGHT,
      healthMode: HealthMode.HEALTHY_NEUTRAL,
    });
    expect(metrics.bmiCategory).toBe(BmiCategory.NORMAL);
    expect(metrics.recommendedHealthMode).toBe(HealthMode.HEALTHY_NEUTRAL);

    const input: DailyPlanInput = {
      wakeTime: '06:30',
      sleepTime: '23:00',
      workStartTime: '08:30',
      workEndTime: '17:30',
      targetDate: '2026-12-14', // Monday (1)
      healthMode: metrics.effectiveHealthMode,
      targetCalories: metrics.targetCalories,
      currentTimeStr: '06:30',
      applyMidDayRule: false,
    };
    const plan = planDailyTasks(input);
    assertHardScheduleInvariants(plan, input);
    expect(plan.isWeekendSchedule).toBe(false);
    expect(plan.tasks.some((t) => t.category === TaskCategory.EXERCISE)).toBe(true);
    expect(plan.tasks.some((t) => t.category === TaskCategory.REST)).toBe(true);
  });

  it('Persona 2: Người thừa cân muốn giảm cân (WEIGHT_LOSS, BMR safety floor)', () => {
    const metrics = calculateHealthMetrics({
      age: 32,
      gender: Gender.FEMALE,
      heightCm: 158,
      weightKg: 68,
      activityLevel: ActivityLevel.SEDENTARY,
      healthMode: HealthMode.WEIGHT_LOSS,
    });
    expect(recommendHealthMode(metrics.bmi)).toBe(HealthMode.WEIGHT_LOSS);
    expect(metrics.targetCalories).toBeGreaterThanOrEqual(metrics.bmr);
    expect(metrics.targetCalories).toBeLessThanOrEqual(metrics.tdee);

    const input: DailyPlanInput = {
      wakeTime: '06:00',
      sleepTime: '22:30',
      workStartTime: '08:00',
      workEndTime: '17:00',
      targetDate: '2026-12-15',
      healthMode: HealthMode.WEIGHT_LOSS,
      targetCalories: metrics.targetCalories,
      currentTimeStr: '06:00',
      applyMidDayRule: false,
    };
    const plan = planDailyTasks(input);
    assertHardScheduleInvariants(plan, input);
    const dinner = plan.tasks.find((t) => t.title.includes('Bữa tối'));
    expect(dinner?.title).toContain('thanh nhẹ');
    expect(dinner?.metadata.caloriesHint).toBe(metrics.calorieSplit.dinner);
  });

  it('Persona 3: Người gầy (BMI < 18.5 -> gợi ý WEIGHT_GAIN, dư calo)', () => {
    const metrics = calculateHealthMetrics({
      age: 21,
      gender: Gender.MALE,
      heightCm: 175,
      weightKg: 52,
      activityLevel: ActivityLevel.MODERATE,
      healthMode: HealthMode.WEIGHT_GAIN,
    });
    expect(metrics.recommendedHealthMode).toBe(HealthMode.WEIGHT_GAIN);
    expect(metrics.targetCalories).toBe(metrics.tdee + 350);

    const input: DailyPlanInput = {
      wakeTime: '06:30',
      sleepTime: '23:00',
      workStartTime: '08:00',
      workEndTime: '17:00',
      targetDate: '2026-12-16',
      healthMode: HealthMode.WEIGHT_GAIN,
      targetCalories: metrics.targetCalories,
      currentTimeStr: '06:30',
      applyMidDayRule: false,
    };
    const plan = planDailyTasks(input);
    assertHardScheduleInvariants(plan, input);
    expect(plan.calorieSplit.breakfast + plan.calorieSplit.lunch + plan.calorieSplit.dinner).toBe(
      metrics.targetCalories,
    );
  });

  it('Persona 4: Người tập Gym (GYM, có bữa phụ protein & tập cách ăn >=60p)', () => {
    const metrics = calculateHealthMetrics({
      age: 25,
      gender: Gender.MALE,
      heightCm: 176,
      weightKg: 70,
      activityLevel: ActivityLevel.MODERATE,
      healthMode: HealthMode.GYM,
    });
    expect(metrics.targetCalories).toBe(metrics.tdee + 200);
    expect(metrics.calorieSplit.snack).toBeGreaterThan(0);

    const input: DailyPlanInput = {
      wakeTime: '06:30',
      sleepTime: '23:30',
      workStartTime: '08:30',
      workEndTime: '17:30',
      targetDate: '2026-12-17',
      healthMode: HealthMode.GYM,
      targetCalories: metrics.targetCalories,
      currentTimeStr: '06:30',
      applyMidDayRule: false,
    };
    const plan = planDailyTasks(input);
    assertHardScheduleInvariants(plan, input);
    const gymTask = plan.tasks.find((t) => t.category === TaskCategory.EXERCISE);
    const snackTask = plan.tasks.find((t) => t.title.includes('Bữa phụ'));
    expect(gymTask?.title).toContain('Gym');
    expect(snackTask).toBeDefined();
    expect(snackTask?.metadata.isRequired).toBe(false);
  });

  it('Persona 5: Sinh viên dậy muộn 09:00, ngủ khuya 01:30 qua 00:00', () => {
    const input: DailyPlanInput = {
      wakeTime: '09:00',
      sleepTime: '01:30',
      workStartTime: '13:00',
      workEndTime: '18:00',
      targetDate: '2026-12-14',
      healthMode: HealthMode.HEALTHY_NEUTRAL,
      targetCalories: 2100,
      currentTimeStr: '09:00',
      dayBoundaryTime: '04:30',
      applyMidDayRule: false,
    };
    const plan = planDailyTasks(input);
    assertHardScheduleInvariants(plan, input);
    const sleep = plan.tasks.find((t) => t.category === TaskCategory.SLEEP);
    expect(sleep?.startTime).toBe('01:30');
    expect(sleep?.endTime).toBe('02:30');
  });

  it('Persona 6: Ca làm chiều tối 13:00-21:00 -> ăn trưa trước ca & tập buổi sáng', () => {
    const input: DailyPlanInput = {
      wakeTime: '07:00',
      sleepTime: '23:30',
      workStartTime: '13:00',
      workEndTime: '21:00',
      targetDate: '2026-12-15',
      healthMode: HealthMode.WEIGHT_LOSS,
      targetCalories: 1700,
      currentTimeStr: '07:00',
      applyMidDayRule: false,
    };
    const plan = planDailyTasks(input);
    assertHardScheduleInvariants(plan, input);
    const ex = plan.tasks.find((t) => t.category === TaskCategory.EXERCISE);
    const lunch = plan.tasks.find((t) => t.title.includes('Bữa trưa'));
    expect(ex).toBeDefined();
    expect(ex!.endTime <= '13:00').toBe(true);
    expect(lunch!.endTime <= '13:00').toBe(true);
  });

  it('Persona 7: Ngày Chủ nhật -> bỏ block giờ làm, lịch vận động ngoài trời cuối tuần', () => {
    const input: DailyPlanInput = {
      wakeTime: '07:00',
      sleepTime: '23:00',
      workStartTime: '08:00',
      workEndTime: '17:30',
      targetDate: '2026-12-13', // Sunday (7)
      healthMode: HealthMode.HEALTHY_NEUTRAL,
      targetCalories: 2000,
      currentTimeStr: '07:00',
      applyMidDayRule: false,
    };
    const plan = planDailyTasks(input);
    assertHardScheduleInvariants(plan, input);
    expect(plan.isWeekendSchedule).toBe(true);
    const ex = plan.tasks.find((t) => t.category === TaskCategory.EXERCISE);
    expect(ex?.title).toContain('cuối tuần');
    expect(ex?.metadata.isWeekendSchedule).toBe(true);
  });

  it('Persona 8: Bệnh lý nền mãn tính -> khóa an toàn về HEALTHY_NEUTRAL + medicalWarning', () => {
    const metrics = calculateHealthMetrics({
      age: 48,
      gender: Gender.MALE,
      heightCm: 168,
      weightKg: 76,
      activityLevel: ActivityLevel.LIGHT,
      healthMode: HealthMode.WEIGHT_LOSS,
      hasChronicCondition: true,
    });
    expect(metrics.effectiveHealthMode).toBe(HealthMode.HEALTHY_NEUTRAL);
    expect(metrics.targetCalories).toBe(metrics.tdee);
    expect(metrics.medicalWarning).toContain('bác sĩ');

    const input: DailyPlanInput = {
      wakeTime: '06:00',
      sleepTime: '22:00',
      workStartTime: '08:00',
      workEndTime: '17:00',
      targetDate: '2026-12-14',
      healthMode: HealthMode.GYM,
      targetCalories: metrics.targetCalories,
      preferences: { hasChronicCondition: true },
      currentTimeStr: '06:00',
      applyMidDayRule: false,
    };
    const plan = planDailyTasks(input);
    assertHardScheduleInvariants(plan, input);
    expect(plan.effectiveHealthMode).toBe(HealthMode.HEALTHY_NEUTRAL);
    expect(plan.warnings.some((w) => w.includes('bác sĩ'))).toBe(true);
  });

  it('Persona 9: Ăn chay + không tự nấu + dị ứng hải sản + ngân sách 150k', () => {
    const input: DailyPlanInput = {
      wakeTime: '06:30',
      sleepTime: '23:00',
      workStartTime: '08:30',
      workEndTime: '17:30',
      targetDate: '2026-12-14',
      healthMode: HealthMode.HEALTHY_NEUTRAL,
      targetCalories: 1900,
      preferences: {
        isVegetarian: true,
        canCook: false,
        allergies: ['hải sản', 'đậu phộng'],
        dailyBudgetVnd: 150000,
      },
      currentTimeStr: '06:30',
      applyMidDayRule: false,
    };
    const plan = planDailyTasks(input);
    assertHardScheduleInvariants(plan, input);
    const lunch = plan.tasks.find((t) => t.title.includes('Bữa trưa'));
    expect(lunch?.metadata.tip).toContain('đạm chay');
    expect(lunch?.metadata.tip).toContain('ăn ngoài');
    expect(lunch?.metadata.tip).toContain('hải sản');
    expect(lunch?.metadata.tip).toContain('60.000đ');
  });

  it('Persona 10: Mid-day onboarding lúc 15:00 giữ slot tương lai và MINI_EVENT', () => {
    const input: DailyPlanInput = {
      wakeTime: '06:30',
      sleepTime: '23:00',
      workStartTime: '08:00',
      workEndTime: '17:00',
      targetDate: '2026-12-14',
      healthMode: HealthMode.HEALTHY_NEUTRAL,
      targetCalories: 2000,
      currentTimeStr: '15:00',
      applyMidDayRule: true,
    };
    const plan = planDailyTasks(input);
    expect(plan.tasks.some((t) => t.title.includes('Bữa sáng'))).toBe(false);
    expect(plan.tasks.some((t) => t.title.includes('Bữa trưa'))).toBe(false);
    expect(plan.tasks.some((t) => t.title.includes('Bữa tối'))).toBe(true);
    expect(plan.tasks.some((t) => t.taskType === TaskType.MINI_EVENT)).toBe(true);
  });

  it('Persona 11: Lịch quá kín 07:00-22:00, ngủ 23:30 -> giữ bất biến cứng & phát warnings', () => {
    const input: DailyPlanInput = {
      wakeTime: '06:00',
      sleepTime: '23:30',
      workStartTime: '07:00',
      workEndTime: '22:00',
      targetDate: '2026-12-14',
      healthMode: HealthMode.GYM,
      targetCalories: 2400,
      currentTimeStr: '06:00',
      applyMidDayRule: false,
    };
    const plan = planDailyTasks(input);
    assertHardScheduleInvariants(plan, input);
    expect(plan.isFeasible).toBe(false);
    expect(plan.warnings.length).toBeGreaterThanOrEqual(1);
    expect(
      plan.tasks.some(
        (t) =>
          t.taskType === TaskType.MAIN &&
          t.category === TaskCategory.EXERCISE,
      ),
    ).toBe(false);
  });

  it('Persona 12: Người tắt nghỉ trưa (skipLunchNap = true) -> không tạo REST', () => {
    const input: DailyPlanInput = {
      wakeTime: '06:30',
      sleepTime: '22:30',
      workStartTime: '08:00',
      workEndTime: '17:00',
      targetDate: '2026-12-14',
      healthMode: HealthMode.HEALTHY_NEUTRAL,
      preferences: { skipLunchNap: true },
      currentTimeStr: '06:30',
      applyMidDayRule: false,
    };
    const plan = planDailyTasks(input);
    assertHardScheduleInvariants(plan, input);
    expect(
      plan.tasks.some(
        (t) =>
          t.taskType === TaskType.MAIN && t.category === TaskCategory.REST,
      ),
    ).toBe(false);
  });

  it('Persona 13: Lịch tuần 7 ngày phân biệt T2-T7 đi làm với Chủ nhật nghỉ', () => {
    const week = planWeekSchedule(
      {
        wakeTime: '06:30',
        sleepTime: '23:00',
        workStartTime: '08:30',
        workEndTime: '17:30',
        healthMode: HealthMode.WEIGHT_LOSS,
        targetCalories: 1800,
        preferences: { workDays: DEFAULT_WORK_DAYS },
        currentTimeStr: '08:00',
        applyMidDayRule: false,
      },
      '2026-12-14', // Monday -> Sunday 2026-12-20
    );
    expect(week.days).toHaveLength(7);
    const monday = week.days[0];
    const saturday = week.days[5];
    const sunday = week.days[6];
    expect(monday.dayOfWeek).toBe(1);
    expect(monday.isWeekendSchedule).toBe(false);
    expect(saturday.dayOfWeek).toBe(6);
    expect(saturday.isWeekendSchedule).toBe(false);
    expect(sunday.dayOfWeek).toBe(7);
    expect(sunday.isWeekendSchedule).toBe(true);
  });

  it('calculateQuantitativeSafetyLimits should personalize water cap & looser step rest warning by user health', () => {
    const underweightSedentary = calculateQuantitativeSafetyLimits({
      age: 21,
      weightKg: 42,
      activityLevel: ActivityLevel.SEDENTARY,
      bmiCategory: BmiCategory.UNDERWEIGHT,
      targetWaterMl: 1500,
      targetSteps: 6000,
    });
    expect(underweightSedentary.waterMaxMl).toBe(2400);
    expect(underweightSedentary.stepsRestWarningThreshold).toBe(10000);
    expect(underweightSedentary.stepsHardMax).toBe(16000);

    const healthyGym = calculateQuantitativeSafetyLimits({
      age: 26,
      weightKg: 85,
      activityLevel: ActivityLevel.VERY_ACTIVE,
      bmiCategory: BmiCategory.NORMAL,
      healthMode: HealthMode.GYM,
      targetWaterMl: 3000,
      targetSteps: 12000,
    });
    expect(healthyGym.waterMaxMl).toBe(4600);
    expect(healthyGym.stepsRestWarningThreshold).toBe(24000);
    expect(healthyGym.stepsHardMax).toBe(33500);

    const chronicModerate = calculateQuantitativeSafetyLimits({
      age: 55,
      weightKg: 65,
      activityLevel: ActivityLevel.MODERATE,
      bmiCategory: BmiCategory.NORMAL,
      hasChronicCondition: true,
      targetWaterMl: 2300,
      targetSteps: 10000,
    });
    expect(chronicModerate.waterMaxMl).toBe(2800);
    expect(chronicModerate.stepsRestWarningThreshold).toBe(13000);
    expect(chronicModerate.stepsHardMax).toBe(15000);
  });
});

describe('Chặng 2 — MiniEventSelector & WeeklyStatsCalculator', () => {
  it('resolveMiniEventCatalog should parse Admin JSON config, skip inactive items and fallback on bad JSON', () => {
    const customJson = JSON.stringify([
      {
        key: 'admin_event_1',
        title: 'Thở sâu 3 phút',
        tip: 'Hít sâu và thở chậm.',
        category: 'REST',
        timeSlot: 'WORKING',
        basePoints: 15,
        durationMinutes: 10,
        isActive: true,
      },
      {
        key: 'disabled_event',
        title: 'Đã tắt',
        tip: 'Không hiển thị.',
        isActive: false,
      },
    ]);
    const parsed = resolveMiniEventCatalog(customJson);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].key).toBe('admin_event_1');
    expect(parsed[0].basePoints).toBe(15);
    expect(parsed[0].durationMinutes).toBe(10);

    expect(resolveMiniEventCatalog('not-valid-json')).toEqual(
      DEFAULT_MINI_EVENT_CATALOG,
    );
    expect(resolveMiniEventCatalog('[]')).toEqual(DEFAULT_MINI_EVENT_CATALOG);
  });

  it('planDailyMiniEvents should emit 1 IMMEDIATE + up to 2 SCHEDULED_SLOT events strictly outside sleep window', () => {
    const events = planDailyMiniEvents({
      currentTimeStr: '08:00',
      wakeTime: '06:30',
      sleepTime: '23:00',
      workStartTime: '08:30',
      workEndTime: '17:30',
      isWeekendSchedule: false,
      isWorkDay: true,
      existingMainTasks: [
        { startTime: '07:00', endTime: '07:45' },
        { startTime: '12:00', endTime: '12:45' },
        { startTime: '19:00', endTime: '19:45' },
        { startTime: '23:00', endTime: '00:00' },
      ],
      randomSeed: 'user-1:2026-12-14',
    });

    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(events[0].metadata.triggerMode).toBe('IMMEDIATE');
    expect(events[0].startTime).toBe('08:00');

    const scheduled = events.filter(
      (e) => e.metadata.triggerMode === 'SCHEDULED_SLOT',
    );
    expect(scheduled.length).toBeGreaterThanOrEqual(1);
    for (const ev of scheduled) {
      const start = normalizeMinutesForDayBoundary(ev.startTime, '04:30');
      const end = normalizeMinutesForDayBoundary(ev.endTime, '04:30');
      expect(start).toBeGreaterThanOrEqual(
        normalizeMinutesForDayBoundary('08:35', '04:30'),
      );
      expect(end).toBeLessThanOrEqual(
        normalizeMinutesForDayBoundary('22:30', '04:30'),
      );
    }
  });

  it('evaluateScheduledMiniEventStatus handles UPCOMING, ONGOING and MISSED windows', () => {
    expect(
      evaluateScheduledMiniEventStatus({
        startTime: '15:00',
        endTime: '15:15',
        status: TaskStatus.UPCOMING,
        currentTimeStr: '14:55',
      }).status,
    ).toBe(TaskStatus.UPCOMING);

    const ongoing = evaluateScheduledMiniEventStatus({
      startTime: '15:00',
      endTime: '15:15',
      status: TaskStatus.UPCOMING,
      currentTimeStr: '15:05',
      currentSecond: 30,
    });
    expect(ongoing.status).toBe(TaskStatus.ONGOING);
    expect(ongoing.remainingSeconds).toBe(570);

    expect(
      evaluateScheduledMiniEventStatus({
        startTime: '15:00',
        endTime: '15:15',
        status: TaskStatus.UPCOMING,
        currentTimeStr: '15:15',
      }).status,
    ).toBe(TaskStatus.MISSED);
  });

  it('pickPostCheckBonusMiniEvent enforces sleep window, active lock, daily cap and chance', () => {
    const spawned = pickPostCheckBonusMiniEvent({
      currentTimeStr: '14:00',
      wakeTime: '06:30',
      sleepTime: '23:00',
      isWeekendSchedule: false,
      isWorkDay: true,
      existingDailyMiniEventCount: 1,
      hasActiveMiniEvent: false,
      usedTemplateKeys: ['stretch_shoulders'],
      config: { maxDailyMiniEvents: 4, postCheckChance: 0.5 },
      randomValue: 0.2,
      pickRandomValue: 0.1,
    });
    expect(spawned).not.toBeNull();
    expect(spawned?.metadata.triggerMode).toBe('IMMEDIATE');

    // Blocked when another mini event is active
    expect(
      pickPostCheckBonusMiniEvent({
        currentTimeStr: '14:00',
        wakeTime: '06:30',
        sleepTime: '23:00',
        isWeekendSchedule: false,
        isWorkDay: true,
        existingDailyMiniEventCount: 1,
        hasActiveMiniEvent: true,
        usedTemplateKeys: [],
        randomValue: 0.0,
      }),
    ).toBeNull();

    // Blocked during sleep window
    expect(
      pickPostCheckBonusMiniEvent({
        currentTimeStr: '23:10',
        wakeTime: '06:30',
        sleepTime: '23:00',
        isWeekendSchedule: false,
        isWorkDay: true,
        existingDailyMiniEventCount: 1,
        hasActiveMiniEvent: false,
        usedTemplateKeys: [],
        randomValue: 0.0,
      }),
    ).toBeNull();
  });

  it('calculateWeeklyDisciplineStats computes Method A streak, keeps morning streak and averages only active days', () => {
    // Today is Saturday 2026-12-19, profile created Thursday 2026-12-17 (3 active days: T5, T6, T7)
    const stats = calculateWeeklyDisciplineStats({
      effectiveToday: '2026-12-19',
      profileCreatedDate: '2026-12-17',
      progressRecords: [
        { progressDate: '2026-12-17', completionRate: 85 },
        { progressDate: '2026-12-18', completionRate: 90 },
        { progressDate: '2026-12-19', completionRate: 25 },
      ],
      taskRecords: [
        // Thu: all required COMPLETED (even buffer 1x counts for Method A!)
        { taskDate: '2026-12-17', taskType: TaskType.MAIN, status: TaskStatus.COMPLETED, metadata: { isRequired: true } },
        { taskDate: '2026-12-17', taskType: TaskType.MAIN, status: TaskStatus.UPCOMING, metadata: { isRequired: false } },
        // Fri: all required COMPLETED
        { taskDate: '2026-12-18', taskType: TaskType.MAIN, status: TaskStatus.COMPLETED, metadata: { isRequired: true } },
        // Sat (today): not finished yet -> streak still kept at 2 from Thu + Fri
        { taskDate: '2026-12-19', taskType: TaskType.MAIN, status: TaskStatus.COMPLETED, metadata: { isRequired: true } },
        { taskDate: '2026-12-19', taskType: TaskType.MAIN, status: TaskStatus.UPCOMING, metadata: { isRequired: true } },
      ],
      quantitativeRecords: [
        { taskDate: '2026-12-17', metricType: QuantitativeMetricType.WATER, currentValue: 2000 },
        { taskDate: '2026-12-18', metricType: QuantitativeMetricType.WATER, currentValue: 2200 },
        { taskDate: '2026-12-19', metricType: QuantitativeMetricType.WATER, currentValue: 600 },
        { taskDate: '2026-12-17', metricType: QuantitativeMetricType.STEPS, currentValue: 6000 },
        { taskDate: '2026-12-18', metricType: QuantitativeMetricType.STEPS, currentValue: 9000 },
        { taskDate: '2026-12-19', metricType: QuantitativeMetricType.STEPS, currentValue: 3000 },
      ],
      checkLogs: [
        { taskDate: '2026-12-17', checkType: TaskCheckType.EXACT_WINDOW },
        { taskDate: '2026-12-18', checkType: TaskCheckType.BUFFER_WINDOW },
        { taskDate: '2026-12-19', checkType: TaskCheckType.EXACT_WINDOW },
        { taskDate: '2026-12-19', checkType: TaskCheckType.MINI_EVENT }, // excluded from MAIN on-time rate
      ],
    });

    expect(stats.weekStartDate).toBe('2026-12-14');
    expect(stats.weekEndDate).toBe('2026-12-20');
    expect(stats.activeDaysCount).toBe(3);
    expect(stats.currentStreak).toBe(2);
    expect(stats.averageCompletionRate).toBe(66.7);
    expect(stats.onTimeCheckInRate).toBe(67); // 2/3 MAIN checks
    expect(stats.totalMainChecksInWeek).toBe(3);
    expect(stats.averageWaterMl).toBe(1600); // (2000+2200+600)/3
    expect(stats.averageSteps).toBe(6000); // (6000+9000+3000)/3
    expect(stats.days[0].status).toBe('INACTIVE'); // Mon before account creation
    expect(stats.days[3].status).toBe('COMPLETED'); // Thu
    expect(stats.days[4].status).toBe('COMPLETED'); // Fri
    expect(stats.days[5].status).toBe('TODAY_IN_PROGRESS'); // Sat
    expect(stats.days[6].status).toBe('FUTURE'); // Sun
  });
});
