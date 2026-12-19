import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { evaluateTimeWindow, toMinutes } from './../src/common/time.utils';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface QuantitativeTaskBody {
  id: string;
  metricType: string;
  currentValue: number;
  targetValue: number;
  stepIncrement: number;
  pointsEarned: number;
}

interface MainTaskBody {
  id: string;
  category: string;
  title: string;
  startTime: string;
  endTime: string;
  bufferMinutes: number;
  status: string;
  metadata?: {
    tip?: string;
    caloriesHint?: number;
    isRequired?: boolean;
    isWeekendSchedule?: boolean;
  };
}

interface DashboardBody {
  date: string;
  currentTime: string;
  dayBoundaryTime: string;
  scheduleWarnings?: string[];
  isWeekendSchedule?: boolean;
  progress: {
    mainTaskPoints: number;
    quantitativePoints: number;
    eventVaultPoints: number;
    isVaultUnlocked: boolean;
    completionRate: number;
    totalPointsEarned: number;
    totalMaxPoints: number;
  };
  quantitativeTasks: QuantitativeTaskBody[];
  mainTasks: MainTaskBody[];
  miniEvents: MainTaskBody[];
}

describe('Core User Flow on PostgreSQL (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: false,
      }),
    );
    app.setGlobalPrefix('api/v1');
    await app.init();

    dataSource = app.get(DataSource);
  });

  afterAll(async () => {
    if (createdUserIds.length > 0 && dataSource?.isInitialized) {
      for (const uid of createdUserIds) {
        await dataSource.query('DELETE FROM users WHERE id = $1', [uid]);
      }
    }
    if (app) {
      await app.close();
    }
  });

  it('completes Register -> Onboarding -> Dashboard -> Water/Steps/MiniEvent/Check + Idempotency -> Nổ hũ -> Profile Update', async () => {
    const server = app.getHttpServer();
    const testEmail = `e2e.verify.${Date.now()}@example.com`;
    const testPassword = 'Password123!';

    // 1. Register
    const regRes = await request(server)
      .post('/api/v1/auth/register')
      .send({
        email: testEmail,
        password: testPassword,
        nickname: 'E2E Runner',
      })
      .expect(201);

    const regBody = regRes.body as {
      accessToken: string;
      user: { id: string; hasProfile: boolean; nickname: string };
    };
    createdUserIds.push(regBody.user.id);
    expect(regBody.accessToken).toBeTruthy();
    expect(regBody.user.hasProfile).toBe(false);

    // 2. Login
    const loginRes = await request(server)
      .post('/api/v1/auth/login')
      .send({
        email: testEmail,
        password: testPassword,
      })
      .expect(201);
    const token = (loginRes.body as { accessToken: string }).accessToken;
    expect(token).toBeTruthy();

    // 3. Verify empty profile before onboarding
    const preProfileRes = await request(server)
      .get('/api/v1/profile')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect((preProfileRes.body as { profile: unknown }).profile).toBeNull();

    // 4. Determine current Ho Chi Minh clock via /dashboard/today before onboarding
    const preDashRes = await request(server)
      .get('/api/v1/dashboard/today')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const preDash = preDashRes.body as DashboardBody;
    const currentMins = toMinutes(preDash.currentTime);
    const isDaytimeWindow = currentMins >= 270 && currentMins < 1380;
    const initialSleepTime = isDaytimeWindow ? '00:00' : preDash.currentTime;

    await sleep(1100);

    // 5. Onboarding POST /api/v1/profile
    const onboardRes = await request(server)
      .post('/api/v1/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({
        birthDate: '2004-05-15',
        gender: 'MALE',
        heightCm: 170,
        weightKg: 60,
        activityLevel: 'MODERATE',
        wakeTime: '06:30',
        sleepTime: initialSleepTime,
        workStartTime: '08:00',
        workEndTime: '17:30',
      })
      .expect(201);

    const onboardProfile = (
      onboardRes.body as {
        profile: {
          bmi: number;
          bmiCategory: string;
          targetWaterMl: number;
          targetSteps: number;
        };
      }
    ).profile;
    expect(onboardProfile.bmi).toBe(20.8);
    expect(onboardProfile.bmiCategory).toBe('NORMAL');
    expect(onboardProfile.targetWaterMl).toBe(2100);
    expect(onboardProfile.targetSteps).toBe(10000);

    // 6. GET /api/v1/dashboard/today (biological task order + dynamic steps increment = 500)
    const dashRes = await request(server)
      .get('/api/v1/dashboard/today')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const dash = dashRes.body as DashboardBody;

    const waterTask = dash.quantitativeTasks.find(
      (q) => q.metricType === 'WATER',
    );
    const stepsTask = dash.quantitativeTasks.find(
      (q) => q.metricType === 'STEPS',
    );
    expect(waterTask).toBeDefined();
    expect(stepsTask).toBeDefined();
    expect(waterTask?.stepIncrement).toBe(200);
    expect(stepsTask?.stepIncrement).toBe(500);
    expect(dash.miniEvents.length).toBeGreaterThanOrEqual(1);

    if (isDaytimeWindow && dash.mainTasks.length >= 2) {
      const sleepIdx = dash.mainTasks.findIndex((t) => t.category === 'SLEEP');
      expect(sleepIdx).toBe(dash.mainTasks.length - 1);
    }

    // 7. Water increment + duplicate clientEventId idempotency
    const waterEventId = `e2e-water-${Date.now()}`;
    const waterRes1 = await request(server)
      .post(`/api/v1/quantitative/${waterTask!.id}/increment`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 200, clientEventId: waterEventId })
      .expect(201);
    const waterBody1 = waterRes1.body as {
      alreadyProcessed: boolean;
      task: QuantitativeTaskBody;
      updatedProgress: DashboardBody['progress'];
    };
    expect(waterBody1.alreadyProcessed).toBe(false);
    expect(waterBody1.task.currentValue).toBe(200);

    const waterRes2 = await request(server)
      .post(`/api/v1/quantitative/${waterTask!.id}/increment`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 200, clientEventId: waterEventId })
      .expect(201);
    const waterBody2 = waterRes2.body as {
      alreadyProcessed: boolean;
      task: QuantitativeTaskBody;
    };
    expect(waterBody2.alreadyProcessed).toBe(true);
    expect(waterBody2.task.currentValue).toBe(200);

    // 8. Steps increment +500
    const stepsRes = await request(server)
      .post(`/api/v1/quantitative/${stepsTask!.id}/increment`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 500, clientEventId: `e2e-steps-${Date.now()}` })
      .expect(201);
    expect((stepsRes.body as { task: QuantitativeTaskBody }).task.currentValue).toBe(
      500,
    );

    await sleep(1100);

    // 9. Complete Mini Event -> stored in Vault (isVaultUnlocked = false)
    const miniEvent = dash.miniEvents[0];
    const miniRes = await request(server)
      .post(`/api/v1/mini-events/${miniEvent.id}/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        clientTime: new Date().toISOString(),
        clientEventId: `e2e-mini-${Date.now()}`,
      })
      .expect(201);
    const miniBody = miniRes.body as {
      eventVaultPoints: number;
      isVaultUnlocked: boolean;
      updatedProgress: DashboardBody['progress'];
    };
    expect(miniBody.eventVaultPoints).toBe(10);
    expect(miniBody.isVaultUnlocked).toBe(false);

    // 10. Reject too-early main task check with 400
    const tooEarlyTask = dash.mainTasks.find(
      (t) =>
        evaluateTimeWindow(t, dash.currentTime, dash.dayBoundaryTime)
          .isTooEarly,
    );
    if (tooEarlyTask) {
      await request(server)
        .post(`/api/v1/tasks/${tooEarlyTask.id}/check`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          clientTime: new Date().toISOString(),
          clientEventId: `e2e-early-${Date.now()}`,
        })
        .expect(400);
    }

    // 11. Update profile: change weight to 80kg (water -> 2800ml) & move sleepTime to now -> syncExistingTargetsForDate
    const updateRes = await request(server)
      .post('/api/v1/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({
        birthDate: '2004-05-15',
        gender: 'MALE',
        heightCm: 170,
        weightKg: 80,
        activityLevel: 'MODERATE',
        wakeTime: '06:30',
        sleepTime: dash.currentTime,
        workStartTime: '08:00',
        workEndTime: '17:30',
      })
      .expect(201);
    const updatedProfile = (
      updateRes.body as { profile: { targetWaterMl: number } }
    ).profile;
    expect(updatedProfile.targetWaterMl).toBe(2800);

    const dashAfterUpdateRes = await request(server)
      .get('/api/v1/dashboard/today')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const dashAfterUpdate = dashAfterUpdateRes.body as DashboardBody;
    const syncedWater = dashAfterUpdate.quantitativeTasks.find(
      (q) => q.metricType === 'WATER',
    );
    expect(syncedWater?.targetValue).toBe(2800);

    await sleep(1100);

    // 12. Check SLEEP task -> EXACT_WINDOW (x2) + Unlock Vault (Nổ hũ) + Idempotency
    const sleepTask = dashAfterUpdate.mainTasks.find(
      (t) => t.category === 'SLEEP',
    );
    expect(sleepTask).toBeDefined();
    expect(sleepTask?.status).toBe('ONGOING');

    const sleepCheckEventId = `e2e-sleep-${Date.now()}`;
    const sleepCheckRes = await request(server)
      .post(`/api/v1/tasks/${sleepTask!.id}/check`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        clientTime: new Date().toISOString(),
        clientEventId: sleepCheckEventId,
      })
      .expect(201);
    const sleepBody = sleepCheckRes.body as {
      checkType: string;
      pointsAwarded: number;
      isVaultUnlocked: boolean;
      justUnlockedVault: boolean;
      vaultPointsReleased: number;
      alreadyProcessed: boolean;
      updatedProgress: DashboardBody['progress'];
    };
    expect(sleepBody.alreadyProcessed).toBe(false);
    expect(sleepBody.checkType).toBe('EXACT_WINDOW');
    expect(sleepBody.pointsAwarded).toBe(20);
    expect(sleepBody.isVaultUnlocked).toBe(true);
    expect(sleepBody.justUnlockedVault).toBe(true);
    expect(sleepBody.vaultPointsReleased).toBe(10);
    expect(sleepBody.updatedProgress.mainTaskPoints).toBe(20);
    expect(sleepBody.updatedProgress.eventVaultPoints).toBe(10);

    const sleepCheckDupRes = await request(server)
      .post(`/api/v1/tasks/${sleepTask!.id}/check`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        clientTime: new Date().toISOString(),
        clientEventId: sleepCheckEventId,
      })
      .expect(201);
    const sleepDupBody = sleepCheckDupRes.body as {
      alreadyProcessed: boolean;
      justUnlockedVault: boolean;
      updatedProgress: DashboardBody['progress'];
    };
    expect(sleepDupBody.alreadyProcessed).toBe(true);
    expect(sleepDupBody.justUnlockedVault).toBe(false);
    expect(sleepDupBody.updatedProgress.mainTaskPoints).toBe(20);

    // 13. Verify /database/health does not leak DB or username
    const dbHealthRes = await request(server)
      .get('/api/v1/database/health')
      .expect(200);
    const dbHealthBody = dbHealthRes.body as Record<string, unknown>;
    expect(dbHealthBody.status).toBe('connected');
    expect(dbHealthBody.database).toBeUndefined();
    expect(dbHealthBody.username).toBeUndefined();
  }, 30000);

  it('Stage 1 E2E: Personalized GYM onboarding, chronic safety lock, safe re-plan & 7-day weekly-plan', async () => {
    const server = app.getHttpServer();
    const uniqueSuffix = `s1-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const email = `e2e.${uniqueSuffix}@example.com`;
    const password = 'E2ePassword123!';

    const regRes = await request(server)
      .post('/api/v1/auth/register')
      .send({
        email,
        password,
        nickname: 'Stage1Tester',
      })
      .expect(201);
    createdUserIds.push((regRes.body as { user: { id: string } }).user.id);

    const loginRes = await request(server)
      .post('/api/v1/auth/login')
      .send({ email, password })
      .expect(201);
    const token = (loginRes.body as { accessToken: string }).accessToken;

    await sleep(1100);

    // 1. Onboarding with GYM + preferences
    const gymProfileRes = await request(server)
      .post('/api/v1/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({
        birthDate: '2001-04-10',
        gender: 'MALE',
        heightCm: 175,
        weightKg: 70,
        activityLevel: 'MODERATE',
        wakeTime: '06:30',
        sleepTime: '23:30',
        workStartTime: '08:30',
        workEndTime: '17:30',
        healthMode: 'GYM',
        preferences: {
          workDays: [1, 2, 3, 4, 5, 6],
          isVegetarian: true,
          allergies: ['hải sản'],
          dailyBudgetVnd: 150000,
        },
      })
      .expect(201);

    const gymProfile = (
      gymProfileRes.body as {
        profile: {
          healthMode: string;
          recommendedHealthMode: string;
          preferences: { workDays: number[]; isVegetarian: boolean };
        };
      }
    ).profile;
    expect(gymProfile.healthMode).toBe('GYM');
    expect(gymProfile.recommendedHealthMode).toBe('HEALTHY_NEUTRAL');
    expect(gymProfile.preferences.workDays).toEqual([1, 2, 3, 4, 5, 6]);
    expect(gymProfile.preferences.isVegetarian).toBe(true);

    // 2. Dashboard reflects schedule metadata & caloriesHint
    const dashRes = await request(server)
      .get('/api/v1/dashboard/today')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const dash = dashRes.body as DashboardBody;
    expect(Array.isArray(dash.scheduleWarnings)).toBe(true);
    expect(typeof dash.isWeekendSchedule).toBe('boolean');

    const mealTask = dash.mainTasks.find((t) => t.category === 'MEAL');
    if (mealTask) {
      expect(mealTask.metadata?.caloriesHint).toBeGreaterThan(0);
      expect(typeof mealTask.metadata?.isRequired).toBe('boolean');
    }

    // 3. Check any currently valid MAIN task -> update profile -> COMPLETED task is preserved
    const checkableTask = dash.mainTasks.find((t) => {
      const ev = evaluateTimeWindow(t, dash.currentTime, dash.dayBoundaryTime);
      return !ev.isTooEarly && !ev.isExpired;
    });

    if (checkableTask) {
      await sleep(1100);
      await request(server)
        .post(`/api/v1/tasks/${checkableTask.id}/check`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          clientTime: new Date().toISOString(),
          clientEventId: `e2e-s1-check-${Date.now()}`,
        })
        .expect(201);
    }

    await sleep(1100);
    await request(server)
      .post('/api/v1/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({
        birthDate: '2001-04-10',
        gender: 'MALE',
        heightCm: 175,
        weightKg: 70,
        activityLevel: 'MODERATE',
        wakeTime: '06:30',
        sleepTime: '23:30',
        workStartTime: '09:00',
        workEndTime: '18:00',
        healthMode: 'WEIGHT_LOSS',
        preferences: {
          workDays: [1, 2, 3, 4, 5, 6],
        },
      })
      .expect(201);

    if (checkableTask) {
      const dashAfter = (
        await request(server)
          .get('/api/v1/dashboard/today')
          .set('Authorization', `Bearer ${token}`)
          .expect(200)
      ).body as DashboardBody;
      const preserved = dashAfter.mainTasks.find(
        (t) => t.id === checkableTask.id,
      );
      expect(preserved).toBeDefined();
      expect(preserved?.status).toBe('COMPLETED');
    }

    // 4. Chronic condition safety lock overrides GYM -> HEALTHY_NEUTRAL + medicalWarning
    await sleep(1100);
    const chronicRes = await request(server)
      .post('/api/v1/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({
        birthDate: '2001-04-10',
        gender: 'MALE',
        heightCm: 175,
        weightKg: 70,
        activityLevel: 'MODERATE',
        wakeTime: '06:30',
        sleepTime: '23:30',
        workStartTime: '09:00',
        workEndTime: '18:00',
        healthMode: 'GYM',
        preferences: {
          workDays: [1, 2, 3, 4, 5, 6],
          hasChronicCondition: true,
        },
      })
      .expect(201);
    const chronicProfile = (
      chronicRes.body as {
        profile: { healthMode: string; medicalWarning: string | null };
      }
    ).profile;
    expect(chronicProfile.healthMode).toBe('HEALTHY_NEUTRAL');
    expect(chronicProfile.medicalWarning).toContain('bác sĩ');

    // 5. GET /api/v1/dashboard/weekly-plan -> 7 days, Sunday isWeekendSchedule = true
    const weekRes = await request(server)
      .get('/api/v1/dashboard/weekly-plan')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const weekBody = weekRes.body as {
      days: Array<{
        dayOfWeek: number;
        isWeekendSchedule: boolean;
        tasks: unknown[];
      }>;
    };
    expect(weekBody.days).toHaveLength(7);
    const sunday = weekBody.days.find((d) => d.dayOfWeek === 7);
    expect(sunday?.isWeekendSchedule).toBe(true);
    for (const d of weekBody.days.filter((x) => x.dayOfWeek >= 1 && x.dayOfWeek <= 6)) {
      expect(d.isWeekendSchedule).toBe(false);
    }

    // 6. Stage 2: GET /api/v1/dashboard/weekly-stats returns real 7-day metrics
    const statsRes = await request(server)
      .get('/api/v1/dashboard/weekly-stats')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const statsBody = statsRes.body as {
      weekStartDate: string;
      weekEndDate: string;
      currentStreak: number;
      averageCompletionRate: number;
      onTimeCheckInRate: number;
      totalMainChecksInWeek: number;
      averageWaterMl: number;
      averageSteps: number;
      activeDaysCount: number;
      days: Array<{ dayOfWeek: number; status: string }>;
    };
    expect(statsBody.days).toHaveLength(7);
    expect(statsBody.activeDaysCount).toBeGreaterThanOrEqual(1);
    expect(typeof statsBody.currentStreak).toBe('number');
    expect(typeof statsBody.onTimeCheckInRate).toBe('number');
    if (checkableTask) {
      expect(statsBody.totalMainChecksInWeek).toBeGreaterThanOrEqual(1);
    }
  }, 30000);
});
