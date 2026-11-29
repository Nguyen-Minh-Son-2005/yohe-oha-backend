import { BadRequestException } from '@nestjs/common';
import {
  evaluateTimeWindow,
  getEffectiveDate,
  getZonedClock,
  resolveScheduleSlot,
} from '../src/common/time.utils';
import { DashboardService } from '../src/modules/dashboard/dashboard.service';
import { ProfileService } from '../src/modules/profile/profile.service';
import { TaskInitService } from '../src/modules/task-init/task-init.service';

describe('Time Utils (Timezone & 04:30 Day Boundary)', () => {
  const sampleMealTask = {
    startTime: '12:00',
    endTime: '12:45',
    bufferMinutes: 30,
  };

  it('should be ONGOING and inExactWindow when checked inside the task window', () => {
    const result = evaluateTimeWindow(sampleMealTask, '12:20');
    expect(result.inExactWindow).toBe(true);
    expect(result.inBufferWindow).toBe(false);
    expect(result.status).toBe('ONGOING');
  });

  it('should be inBufferWindow and UPCOMING when checked 15 mins before start time', () => {
    const result = evaluateTimeWindow(sampleMealTask, '11:45');
    expect(result.inExactWindow).toBe(false);
    expect(result.inBufferWindow).toBe(true);
    expect(result.status).toBe('UPCOMING');
  });

  it('should be inBufferWindow when checked 20 mins after end time', () => {
    const result = evaluateTimeWindow(sampleMealTask, '13:05');
    expect(result.inExactWindow).toBe(false);
    expect(result.inBufferWindow).toBe(true);
  });

  it('should be MISSED when checked more than buffer time after end time', () => {
    const result = evaluateTimeWindow(sampleMealTask, '13:20');
    expect(result.inExactWindow).toBe(false);
    expect(result.inBufferWindow).toBe(false);
    expect(result.status).toBe('MISSED');
  });

  it('should be UPCOMING and not in buffer when checked long before buffer starts', () => {
    const result = evaluateTimeWindow(sampleMealTask, '10:00');
    expect(result.inExactWindow).toBe(false);
    expect(result.inBufferWindow).toBe(false);
    expect(result.status).toBe('UPCOMING');
  });

  it('should map UTC instant accurately to Asia/Ho_Chi_Minh and apply 04:30 day boundary', () => {
    // 2026-11-29T21:29:00Z = 2026-11-30 04:29 Asia/Ho_Chi_Minh (before 04:30 -> still Nov 29)
    const beforeBoundary = new Date('2026-11-29T21:29:00.000Z');
    expect(getZonedClock(beforeBoundary, 'Asia/Ho_Chi_Minh').timeStr).toBe('04:29');
    expect(getEffectiveDate(beforeBoundary, 'Asia/Ho_Chi_Minh', '04:30')).toBe(
      '2026-11-29',
    );

    // 2026-11-29T21:30:00Z = 2026-11-30 04:30 Asia/Ho_Chi_Minh (at 04:30 -> new day Nov 30)
    const atBoundary = new Date('2026-11-29T21:30:00.000Z');
    expect(getZonedClock(atBoundary, 'Asia/Ho_Chi_Minh').timeStr).toBe('04:30');
    expect(getEffectiveDate(atBoundary, 'Asia/Ho_Chi_Minh', '04:30')).toBe(
      '2026-11-30',
    );
  });

  it('should resolve WORKING, POST_SLEEP, EARLY_MORNING, and exact 11:30 AFTERNOON slots', () => {
    const profile = {
      workStartTime: '08:00',
      workEndTime: '17:00',
      sleepTime: '23:00',
      wakeTime: '06:30',
    };

    expect(resolveScheduleSlot('10:30', profile).slot).toBe('WORKING');
    expect(resolveScheduleSlot('23:35', profile).slot).toBe('POST_SLEEP');
    expect(resolveScheduleSlot('01:15', profile).slot).toBe('POST_SLEEP');
    expect(resolveScheduleSlot('04:29', profile).slot).toBe('POST_SLEEP');
    expect(resolveScheduleSlot('04:30', profile).slot).toBe('EARLY_MORNING');
    expect(resolveScheduleSlot('17:45', profile).slot).toBe('AFTERNOON');

    // Verify integer hour < 11.5 bug is fixed
    expect(resolveScheduleSlot('11:29', null).slot).toBe('MORNING');
    expect(resolveScheduleSlot('11:30', null).slot).toBe('AFTERNOON');
  });
});

describe('DashboardService (Pure-Read GET, Lazy Init, Transaction & Idempotency)', () => {
  const createMockTaskQb = (task: any) => ({
    setLock: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    getOne: jest.fn().mockResolvedValue(task),
  });

  it('getTodayDashboard should NOT call save() on tasks or progress (pure read) and triggers lazy init on empty day', async () => {
    const taskRepo = {
      count: jest.fn().mockResolvedValue(0),
      find: jest.fn().mockResolvedValue([
        {
          id: 't1',
          userId: 'u1',
          taskDate: '2026-11-30',
          title: 'Bữa sáng lành mạnh',
          category: 'MEAL',
          taskType: 'MAIN',
          startTime: '00:00',
          endTime: '00:10',
          bufferMinutes: 0,
          basePoints: 10,
          status: 'UPCOMING',
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
      save: jest.fn(),
    };
    const quantRepo = {
      count: jest.fn().mockResolvedValue(0),
      find: jest.fn().mockResolvedValue([]),
      save: jest.fn(),
    };
    const progressRepo = {
      findOne: jest.fn().mockResolvedValue({
        mainTaskPoints: 0,
        quantitativePoints: 0,
        eventVaultPoints: 0,
        isVaultUnlocked: false,
        completionRate: 0,
      }),
      save: jest.fn(),
    };
    const messageRepo = {
      find: jest.fn().mockResolvedValue([]),
    };
    const configRepo = {
      manager: {
        find: jest.fn().mockResolvedValue([
          { configKey: 'day_boundary_time', configValue: '04:30' },
          { configKey: 'default_timezone', configValue: 'Asia/Ho_Chi_Minh' },
        ]),
      },
    };
    const profileRepo = {
      findOne: jest.fn().mockResolvedValue({
        userId: 'u1',
        timezone: 'Asia/Ho_Chi_Minh',
        sleepTime: '23:00',
        wakeTime: '06:30',
      }),
    };
    const initializeTasksMock = jest.fn().mockResolvedValue(undefined);
    const taskInitService = {
      initializeTasksForDate: initializeTasksMock,
    } as unknown as TaskInitService;

    const dataSource = {
      transaction: jest.fn((cb: (m: any) => Promise<any>) => cb({})),
    };

    const service = new DashboardService(
      dataSource as any,
      taskRepo as any,
      quantRepo as any,
      progressRepo as any,
      messageRepo as any,
      configRepo as any,
      profileRepo as any,
      taskInitService,
    );

    const res = await service.getTodayDashboard('u1');

    expect(initializeTasksMock).toHaveBeenCalledTimes(1);
    expect(taskRepo.save).not.toHaveBeenCalled();
    expect(progressRepo.save).not.toHaveBeenCalled();
    expect(res.mainTasks).toHaveLength(1);
    expect(res.mainTasks[0].title).toBe('Bữa sáng lành mạnh');
  });

  it('getTodayDashboard should reuse cached profile, time configs, and messages on subsequent calls', async () => {
    const cacheStore = new Map<string, unknown>();
    const cacheManager = {
      get: jest.fn((key: string) => Promise.resolve(cacheStore.get(key))),
      set: jest.fn((key: string, val: unknown) => {
        cacheStore.set(key, val);
        return Promise.resolve();
      }),
      del: jest.fn(),
    };
    const taskRepo = {
      count: jest.fn().mockResolvedValue(5),
      find: jest.fn().mockResolvedValue([]),
    };
    const quantRepo = {
      count: jest.fn().mockResolvedValue(2),
      find: jest.fn().mockResolvedValue([]),
    };
    const progressRepo = {
      findOne: jest.fn().mockResolvedValue(null),
    };
    const messageRepo = {
      find: jest.fn().mockResolvedValue([
        { content: 'Chào {time}!', category: 'INSPIRATION', timeSlot: 'ALL', isActive: true },
      ]),
    };
    const configRepo = {
      manager: {
        find: jest.fn().mockResolvedValue([
          { configKey: 'day_boundary_time', configValue: '04:30' },
          { configKey: 'default_timezone', configValue: 'Asia/Ho_Chi_Minh' },
        ]),
      },
    };
    const profileRepo = {
      findOne: jest.fn().mockResolvedValue({
        userId: 'u-cache',
        timezone: 'Asia/Ho_Chi_Minh',
        sleepTime: '23:00',
        wakeTime: '06:30',
      }),
    };

    const service = new DashboardService(
      { transaction: jest.fn() } as any,
      taskRepo as any,
      quantRepo as any,
      progressRepo as any,
      messageRepo as any,
      configRepo as any,
      profileRepo as any,
      {} as any,
      cacheManager as any,
    );

    await service.getTodayDashboard('u-cache');
    await service.getTodayDashboard('u-cache');

    expect(profileRepo.findOne).toHaveBeenCalledTimes(1);
    expect(configRepo.manager.find).toHaveBeenCalledTimes(1);
    expect(messageRepo.find).toHaveBeenCalledTimes(1);
  });

  it('incrementQuantitative should ignore duplicate clientEventId idempotently', async () => {
    const quantTask = {
      id: 'q1',
      userId: 'u1',
      taskDate: '2026-11-30',
      metricType: 'WATER',
      currentValue: 400,
      targetValue: 2000,
      unit: 'ml',
      stepIncrement: 200,
      maxPoints: 20,
      pointsEarned: 4,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const manager = {
      createQueryBuilder: jest.fn(() => createMockTaskQb(quantTask)),
      findOne: jest.fn((entity: any) => {
        if (entity.name === 'QuantitativeLog') {
          return Promise.resolve({ id: 'log1', clientEventId: 'q-evt-1' });
        }
        if (entity.name === 'DailyProgress') {
          return Promise.resolve({
            mainTaskPoints: 0,
            quantitativePoints: 4,
            eventVaultPoints: 0,
            isVaultUnlocked: false,
            completionRate: 10,
          });
        }
        return Promise.resolve(null);
      }),
      find: jest.fn().mockResolvedValue([]),
    };

    const dataSource = {
      transaction: jest.fn((cb: (m: any) => Promise<any>) => cb(manager)),
    };

    const service = new DashboardService(
      dataSource as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    const res = await service.incrementQuantitative('u1', 'q1', 200, 'q-evt-1');
    expect(res.alreadyProcessed).toBe(true);
    expect(res.pointsDiff).toBe(0);
    expect(res.task.currentValue).toBe(400);
    expect(res.updatedProgress.quantitativePoints).toBe(4);
  });

  it('checkTask should handle duplicate clientEventId idempotently inside transaction', async () => {
    const task = {
      id: 't1',
      userId: 'u1',
      taskDate: '2026-11-30',
      title: 'Ngủ',
      category: 'SLEEP',
      taskType: 'MAIN',
      startTime: '22:30',
      endTime: '23:30',
      bufferMinutes: 30,
      basePoints: 10,
      status: 'COMPLETED',
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const manager = {
      createQueryBuilder: jest.fn(() => createMockTaskQb(task)),
      findOne: jest.fn((entity: any) => {
        if (entity.name === 'TaskCheckLog') {
          return Promise.resolve({
            pointsAwarded: 20,
            checkType: 'EXACT_WINDOW',
          });
        }
        if (entity.name === 'DailyProgress') {
          return Promise.resolve({
            mainTaskPoints: 20,
            quantitativePoints: 0,
            eventVaultPoints: 10,
            isVaultUnlocked: true,
            completionRate: 100,
          });
        }
        return Promise.resolve(null);
      }),
      find: jest.fn().mockResolvedValue([task]),
    };

    const dataSource = {
      transaction: jest.fn((cb: (m: any) => Promise<any>) => cb(manager)),
    };

    const service = new DashboardService(
      dataSource as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    const res = await service.checkTask('u1', 't1', undefined, 'evt-123');
    expect(res.alreadyProcessed).toBe(true);
    expect(res.pointsAwarded).toBe(20);
    expect(res.updatedProgress.isVaultUnlocked).toBe(true);
  });

  it('checkTask without duplicate clientEventId should reject already COMPLETED task', async () => {
    const task = { id: 't1', userId: 'u1', status: 'COMPLETED' };
    const manager = {
      createQueryBuilder: jest.fn(() => createMockTaskQb(task)),
      findOne: jest.fn().mockResolvedValue(null),
    };
    const dataSource = {
      transaction: jest.fn((cb: (m: any) => Promise<any>) => cb(manager)),
    };

    const service = new DashboardService(
      dataSource as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.checkTask('u1', 't1', undefined, 'evt-new'),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('ProfileService (Health Metrics, Hydration 35ml/kg, Age 12-100 & Caching)', () => {
  it('should compute Asian BMI, Mifflin-St Jeor BMR/TDEE, 35 ml/kg water, clamp targetCalories >= BMR, and populate cache', async () => {
    const configRepo = {
      manager: {
        find: jest.fn().mockResolvedValue([]),
      },
    };
    const taskInitService = {
      initializeTasksForDate: jest.fn().mockResolvedValue(undefined),
    } as unknown as TaskInitService;

    const manager = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((_cls: any, data: any) => ({ ...data })),
      save: jest.fn((_cls: any, entity: any) =>
        Promise.resolve({ id: 'p1', ...entity }),
      ),
    };
    const dataSource = {
      transaction: jest.fn((cb: (m: any) => Promise<any>) => cb(manager)),
    };
    const cacheStore = new Map<string, unknown>();
    const cacheManager = {
      get: jest.fn((key: string) => Promise.resolve(cacheStore.get(key))),
      set: jest.fn((key: string, val: unknown) => {
        cacheStore.set(key, val);
        return Promise.resolve();
      }),
      del: jest.fn((key: string) => {
        cacheStore.delete(key);
        return Promise.resolve();
      }),
    };
    const profileRepo = {
      findOne: jest.fn(),
    };

    const service = new ProfileService(
      dataSource as any,
      profileRepo as any,
      configRepo as any,
      taskInitService,
      cacheManager as any,
    );

    // Sedentary OBESE_II female: BMR ~ 10*90 + 6.25*155 - 5*45 - 161 = 1482.75 -> 1483
    // TDEE = 1483 * 1.2 = 1780, tdee - 500 = 1280 < 1483 -> clamped to BMR (1483)
    // Water = 90 * 35 = 3150 -> rounded to 100ml = 3200ml
    const res = await service.createOrUpdateProfile('u1', {
      age: 45,
      gender: 'FEMALE',
      heightCm: 155,
      weightKg: 90,
      activityLevel: 'SEDENTARY',
      wakeTime: '06:30',
      sleepTime: '22:30',
      workStartTime: '08:00',
      workEndTime: '17:00',
    });

    expect(res.profile.bmi).toBe(37.5);
    expect(res.profile.bmiCategory).toBe('OBESE_II');
    expect(res.profile.bmr).toBe(1483);
    expect(res.profile.targetCalories).toBeGreaterThanOrEqual(res.profile.bmr);
    expect(res.profile.targetWaterMl).toBe(3200);
    expect(res.profile.timezone).toBe('Asia/Ho_Chi_Minh');

    // Subsequent getProfile('u1') should hit cache without querying DB
    const cachedProfileRes = await service.getProfile('u1');
    expect(cachedProfileRes.profile?.targetWaterMl).toBe(3200);
    expect(profileRepo.findOne).not.toHaveBeenCalled();
  });

  it('should compute 60 kg user water target as 2100 ml (35 ml/kg) and reject age < 12', async () => {
    const configRepo = {
      manager: {
        find: jest.fn().mockResolvedValue([]),
      },
    };
    const taskInitService = {
      initializeTasksForDate: jest.fn().mockResolvedValue(undefined),
    } as unknown as TaskInitService;

    const manager = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((_cls: any, data: any) => ({ ...data })),
      save: jest.fn((_cls: any, entity: any) =>
        Promise.resolve({ id: 'p2', ...entity }),
      ),
    };
    const dataSource = {
      transaction: jest.fn((cb: (m: any) => Promise<any>) => cb(manager)),
    };

    const service = new ProfileService(
      dataSource as any,
      {} as any,
      configRepo as any,
      taskInitService,
    );

    const res = await service.createOrUpdateProfile('u2', {
      age: 22,
      gender: 'MALE',
      heightCm: 170,
      weightKg: 60,
      activityLevel: 'LIGHT',
      wakeTime: '06:30',
      sleepTime: '22:30',
    });
    expect(res.profile.targetWaterMl).toBe(2100);

    await expect(
      service.createOrUpdateProfile('u3', {
        age: 11,
        gender: 'MALE',
        heightCm: 150,
        weightKg: 45,
        activityLevel: 'LIGHT',
        wakeTime: '06:30',
        sleepTime: '22:30',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
