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
}

interface DashboardBody {
  date: string;
  currentTime: string;
  dayBoundaryTime: string;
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
  let createdUserId: string | null = null;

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
    if (createdUserId && dataSource?.isInitialized) {
      await dataSource.query('DELETE FROM users WHERE id = $1', [
        createdUserId,
      ]);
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
    createdUserId = regBody.user.id;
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
});
