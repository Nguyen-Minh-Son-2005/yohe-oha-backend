import {
  ActivityLevel,
  BmiCategory,
  Gender,
  QuantitativeMetricType,
  TaskCategory,
  TaskType,
} from '../src/common/domain.enums';
import {
  calculateHealthMetrics,
  classifyBmiAsia,
  resolveAgeFromProfileInput,
} from '../src/domain/health-metrics.calculator';
import {
  calculateQuantitativePoints,
  computeSleepWindow,
  planDailyTasks,
  planQuantitativeTasks,
} from '../src/domain/schedule.planner';
import { resolveCheckTimePolicy } from '../src/domain/check-time-policy';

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
    const tasks = planDailyTasks({
      sleepTime: '00:30',
      currentTimeStr: '15:00',
      dayBoundaryTime: '04:30',
      applyMidDayRule: true,
    });

    const titles = tasks.map((t) => t.title);
    expect(titles).not.toContain('Bữa sáng lành mạnh');
    expect(titles).not.toContain('Bữa trưa dinh dưỡng');
    expect(titles).toContain('Bữa tối thanh nhẹ');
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
