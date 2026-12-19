import { BadRequestException } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import {
  addMinutesToTimeStr,
  evaluateTimeWindow,
  getEffectiveDate,
  getZonedClock,
  resolveScheduleSlot,
} from '../src/common/time.utils';
import { DashboardService } from '../src/modules/dashboard/dashboard.service';
import { ProgressService } from '../src/modules/dashboard/services/progress.service';
import { MotivationalMessageService } from '../src/modules/dashboard/services/motivational-message.service';
import { TaskActionService } from '../src/modules/dashboard/services/task-action.service';
import { QuantitativeService } from '../src/modules/dashboard/services/quantitative.service';
import { ProfileService } from '../src/modules/profile/profile.service';
import { TaskInitService } from '../src/modules/task-init/task-init.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { JwtStrategy } from '../src/modules/auth/jwt.strategy';
import { GlobalHttpExceptionFilter } from '../src/common/http-exception.filter';
import { ActivityLevel, Gender, UserRole } from '../src/common/domain.enums';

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

  it('should handle post-midnight sleepTime (e.g. 00:30) as a 60-minute window instead of 23 hours', () => {
    const startTime = '00:30';
    const endTime = addMinutesToTimeStr(startTime, 60);
    expect(endTime).toBe('01:30');

    const sleepTask = { startTime, endTime, bufferMinutes: 30 };
    expect(evaluateTimeWindow(sleepTask, '01:00').status).toBe('ONGOING');
    expect(evaluateTimeWindow(sleepTask, '02:01').status).toBe('MISSED');
    expect(evaluateTimeWindow(sleepTask, '23:00').status).toBe('UPCOMING');
  });
});

describe('TaskInitService (Sleep Window & Task Creation)', () => {
  it('should compute SLEEP endTime dynamically as sleepTime + 60 minutes for post-midnight sleepers', async () => {
    const savedTasks: any[] = [];
    const qb = {
      insert: jest.fn().mockReturnThis(),
      into: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      orIgnore: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({}),
    };
    const manager = {
      query: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      createQueryBuilder: jest.fn(() => qb),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn((_cls: any, data: any) => data),
      save: jest.fn((_cls: any, items: any[]) => {
        savedTasks.push(...items);
        return Promise.resolve(items);
      }),
    };

    const service = new TaskInitService();
    await service.initializeTasksForDate(
      manager as any,
      'u1',
      {
        sleepTime: '00:30',
        targetWaterMl: 2000,
        targetSteps: 8000,
      } as any,
      '2026-12-12',
      {
        applyMidDayRule: false,
        currentTimeStr: '08:00',
        dayBoundaryTime: '04:30',
      },
    );

    const sleepTask = savedTasks.find((t) => t.category === 'SLEEP');
    expect(sleepTask).toBeDefined();
    expect(sleepTask.startTime).toBe('00:30');
    expect(sleepTask.endTime).toBe('01:30');
  });

  it('should refresh existing today targets and uncompleted SLEEP window when syncExistingOnUpdate is true', async () => {
    const waterTask = {
      id: 'q-water',
      metricType: 'WATER',
      currentValue: 1000,
      targetValue: 2000,
      maxPoints: 20,
      pointsEarned: 10,
    };
    const stepsTask = {
      id: 'q-steps',
      metricType: 'STEPS',
      currentValue: 0,
      targetValue: 6000,
      maxPoints: 20,
      pointsEarned: 0,
    };
    const sleepTask = {
      id: 't-sleep',
      category: 'SLEEP',
      taskType: 'MAIN',
      status: 'UPCOMING',
      startTime: '22:30',
      endTime: '23:30',
      basePoints: 10,
    };
    const progress = {
      id: 'dp-1',
      mainTaskPoints: 0,
      quantitativePoints: 10,
      eventVaultPoints: 0,
      isVaultUnlocked: false,
      completionRate: 16.7,
    };

    const qb = {
      insert: jest.fn().mockReturnThis(),
      into: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      orIgnore: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({}),
    };
    const manager = {
      query: jest.fn().mockResolvedValue([]),
      findOne: jest.fn((cls: any, opts: any) => {
        if (cls.name === 'SystemConfig') return Promise.resolve(null);
        if (cls.name === 'DailyTask' && opts?.where?.category === 'SLEEP') {
          return Promise.resolve(sleepTask);
        }
        if (cls.name === 'DailyProgress') return Promise.resolve(progress);
        return Promise.resolve(null);
      }),
      find: jest.fn((cls: any) => {
        if (cls.name === 'QuantitativeTask') {
          return Promise.resolve([waterTask, stepsTask]);
        }
        if (cls.name === 'DailyTask') {
          return Promise.resolve([sleepTask]);
        }
        return Promise.resolve([]);
      }),
      createQueryBuilder: jest.fn(() => qb),
      count: jest.fn().mockResolvedValue(5),
      save: jest.fn((_cls: any, entity: any) => Promise.resolve(entity)),
    };

    const service = new TaskInitService();
    await service.initializeTasksForDate(
      manager as any,
      'u1',
      {
        sleepTime: '23:30',
        targetWaterMl: 2500,
        targetSteps: 10000,
      } as any,
      '2026-12-12',
      {
        applyMidDayRule: false,
        currentTimeStr: '15:00',
        dayBoundaryTime: '04:30',
        syncExistingOnUpdate: true,
      },
    );

    expect(waterTask.targetValue).toBe(2500);
    expect(waterTask.pointsEarned).toBe(8); // 1000/2500 * 20
    expect(stepsTask.targetValue).toBe(10000);
    expect(sleepTask.startTime).toBe('23:30');
    expect(sleepTask.endTime).toBe('00:30');
    expect(progress.quantitativePoints).toBe(8);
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

    const progressService = new ProgressService();
    const messageService = new MotivationalMessageService(messageRepo as any);
    const service = new DashboardService(
      dataSource as any,
      taskRepo as any,
      quantRepo as any,
      progressRepo as any,
      configRepo as any,
      profileRepo as any,
      taskInitService,
      progressService,
      messageService,
    );

    const res = await service.getTodayDashboard('u1');

    expect(initializeTasksMock).toHaveBeenCalledTimes(1);
    expect(taskRepo.save).not.toHaveBeenCalled();
    expect(progressRepo.save).not.toHaveBeenCalled();
    expect(res.mainTasks).toHaveLength(1);
    expect(res.mainTasks[0].title).toBe('Bữa sáng lành mạnh');
  });

  it('getTodayDashboard should order post-midnight tasks after daytime tasks relative to 04:30 boundary', async () => {
    const taskRepo = {
      count: jest.fn().mockResolvedValue(3),
      find: jest.fn().mockResolvedValue([
        {
          id: 't-sleep',
          userId: 'u1',
          taskDate: '2026-12-13',
          title: 'Chuẩn bị ngủ & Thả lỏng',
          category: 'SLEEP',
          taskType: 'MAIN',
          startTime: '00:00',
          endTime: '01:00',
          bufferMinutes: 30,
          basePoints: 10,
          status: 'UPCOMING',
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 't-breakfast',
          userId: 'u1',
          taskDate: '2026-12-13',
          title: 'Bữa sáng lành mạnh',
          category: 'MEAL',
          taskType: 'MAIN',
          startTime: '07:00',
          endTime: '07:45',
          bufferMinutes: 30,
          basePoints: 10,
          status: 'UPCOMING',
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 't-dinner',
          userId: 'u1',
          taskDate: '2026-12-13',
          title: 'Bữa tối thanh nhẹ',
          category: 'MEAL',
          taskType: 'MAIN',
          startTime: '19:00',
          endTime: '19:45',
          bufferMinutes: 30,
          basePoints: 10,
          status: 'UPCOMING',
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
    };
    const quantRepo = {
      count: jest.fn().mockResolvedValue(2),
      find: jest.fn().mockResolvedValue([]),
    };
    const progressRepo = {
      findOne: jest.fn().mockResolvedValue(null),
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
        sleepTime: '00:00',
        wakeTime: '06:15',
      }),
    };

    const progressService = new ProgressService();
    const messageService = new MotivationalMessageService(messageRepo as any);
    const service = new DashboardService(
      { transaction: jest.fn() } as any,
      taskRepo as any,
      quantRepo as any,
      progressRepo as any,
      configRepo as any,
      profileRepo as any,
      {} as any,
      progressService,
      messageService,
    );

    const res = await service.getTodayDashboard('u1');
    expect(res.mainTasks.map((t) => t.startTime)).toEqual([
      '07:00',
      '19:00',
      '00:00',
    ]);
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

    const progressService = new ProgressService();
    const messageService = new MotivationalMessageService(
      messageRepo as any,
      cacheManager as any,
    );
    const service = new DashboardService(
      { transaction: jest.fn() } as any,
      taskRepo as any,
      quantRepo as any,
      progressRepo as any,
      configRepo as any,
      profileRepo as any,
      {} as any,
      progressService,
      messageService,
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

    const service = new QuantitativeService(
      dataSource as any,
      new ProgressService(),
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

    const service = new TaskActionService(
      dataSource as any,
      new ProgressService(),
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

    const service = new TaskActionService(
      dataSource as any,
      new ProgressService(),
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
      gender: Gender.FEMALE,
      heightCm: 155,
      weightKg: 90,
      activityLevel: ActivityLevel.SEDENTARY,
      wakeTime: '06:30',
      sleepTime: '22:30',
      workStartTime: '08:00',
      workEndTime: '17:00',
    });

    expect(res.profile.bmi).toBe(37.5);
    expect(res.profile.bmiCategory).toBe('OBESE_II');
    expect(res.profile.bmiClassification.status).toBe('OBESE_II');
    expect(res.profile.bmr).toBe(1483);
    expect(res.profile.targetCalories).toBeGreaterThanOrEqual(res.profile.bmr);
    expect(res.profile.targetWaterMl).toBe(3200);
    expect(res.profile.timezone).toBe('Asia/Ho_Chi_Minh');

    // Subsequent getProfile('u1') should hit cache without querying DB
    const cachedProfileRes = await service.getProfile('u1');
    expect(cachedProfileRes.profile?.targetWaterMl).toBe(3200);
    expect(profileRepo.findOne).not.toHaveBeenCalled();
  });

  it('should return 5-level OBESE_I classification and preserve existing healthMode on profile update', async () => {
    const configRepo = {
      manager: {
        find: jest.fn().mockResolvedValue([]),
      },
    };
    const taskInitService = {
      initializeTasksForDate: jest.fn().mockResolvedValue(undefined),
    } as unknown as TaskInitService;

    const existingProfile = {
      id: 'p-existing',
      userId: 'u-existing',
      healthMode: 'FAT_LOSS',
    };
    const manager = {
      findOne: jest.fn().mockResolvedValue(existingProfile),
      create: jest.fn((_cls: any, data: any) => ({ ...data })),
      save: jest.fn((_cls: any, entity: any) => Promise.resolve(entity)),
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

    // BMI = 75 / (1.7^2) = 26.0 -> OBESE_I
    const res = await service.createOrUpdateProfile('u-existing', {
      age: 28,
      gender: Gender.MALE,
      heightCm: 170,
      weightKg: 75,
      activityLevel: ActivityLevel.MODERATE,
      wakeTime: '06:30',
      sleepTime: '22:30',
    });

    expect(res.profile.bmi).toBe(26);
    expect(res.profile.bmiCategory).toBe('OBESE_I');
    expect(res.profile.bmiClassification).toEqual({
      status: 'OBESE_I',
      label: 'Béo phì Độ I',
    });
    expect(res.profile.healthMode).toBe('FAT_LOSS');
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
      gender: Gender.MALE,
      heightCm: 170,
      weightKg: 60,
      activityLevel: ActivityLevel.LIGHT,
      wakeTime: '06:30',
      sleepTime: '22:30',
    });
    expect(res.profile.targetWaterMl).toBe(2100);

    await expect(
      service.createOrUpdateProfile('u3', {
        age: 11,
        gender: Gender.MALE,
        heightCm: 150,
        weightKg: 45,
        activityLevel: ActivityLevel.LIGHT,
        wakeTime: '06:30',
        sleepTime: '22:30',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('AuthService (Email Normalization)', () => {
  it('login should trim and lowercase email before querying userRepository', async () => {
    const userRepo = {
      findOne: jest.fn().mockResolvedValue(null),
    };
    const jwtService = { sign: jest.fn() };
    const authService = new AuthService(userRepo as any, jwtService as any);

    await expect(
      authService.login({
        email: '  User.Name@Example.COM  ',
        password: 'secret123',
      }),
    ).rejects.toThrow();

    expect(userRepo.findOne).toHaveBeenCalledWith({
      where: { email: 'user.name@example.com' },
      relations: { profile: true },
    });
  });
});

describe('JwtStrategy & GlobalHttpExceptionFilter', () => {
  it('JwtStrategy should cache lightweight user lookup without joining profile', async () => {
    const cacheStore = new Map<string, unknown>();
    const cacheManager = {
      get: jest.fn((key: string) => Promise.resolve(cacheStore.get(key))),
      set: jest.fn((key: string, val: unknown) => {
        cacheStore.set(key, val);
        return Promise.resolve();
      }),
    };
    const userRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'u-jwt',
        email: 'jwt@example.com',
        nickname: 'JWTUser',
        role: UserRole.USER,
      }),
    };
    const configService = {
      getOrThrow: jest.fn().mockReturnValue('test-secret-key'),
    };

    const strategy = new JwtStrategy(
      configService as any,
      userRepo as any,
      cacheManager as any,
    );

    const first = await strategy.validate({ sub: 'u-jwt', email: 'jwt@example.com' });
    const second = await strategy.validate({ sub: 'u-jwt', email: 'jwt@example.com' });

    expect(first.id).toBe('u-jwt');
    expect(second.nickname).toBe('JWTUser');
    expect(userRepo.findOne).toHaveBeenCalledTimes(1);
    expect(userRepo.findOne).toHaveBeenCalledWith({
      where: { id: 'u-jwt' },
      select: { id: true, email: true, nickname: true, role: true },
    });
  });

  it('GlobalHttpExceptionFilter should flatten ValidationPipe array messages into a single message + details', () => {
    const filter = new GlobalHttpExceptionFilter();
    const jsonMock = jest.fn();
    const statusMock = jest.fn(() => ({ json: jsonMock }));
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status: statusMock }),
        getRequest: () => ({ method: 'POST', originalUrl: '/api/v1/profile?x=1' }),
      }),
    };

    filter.catch(
      new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        message: ['Chiều cao tối thiểu là 50 cm', 'Cân nặng tối thiểu là 20 kg'],
      }),
      host as any,
    );

    expect(statusMock).toHaveBeenCalledWith(400);
    expect(jsonMock).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Chiều cao tối thiểu là 50 cm',
        details: ['Chiều cao tối thiểu là 50 cm', 'Cân nặng tối thiểu là 20 kg'],
        path: '/api/v1/profile',
      }),
    );
  });

  it('GlobalHttpExceptionFilter should localize 429 ThrottlerException into Vietnamese spam error', () => {
    const filter = new GlobalHttpExceptionFilter();
    const jsonMock = jest.fn();
    const statusMock = jest.fn(() => ({ json: jsonMock }));
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status: statusMock }),
        getRequest: () => ({ method: 'POST', originalUrl: '/api/v1/quantitative/q1/increment' }),
      }),
    };

    filter.catch(new ThrottlerException(), host as any);

    expect(statusMock).toHaveBeenCalledWith(429);
    expect(jsonMock).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 429,
        error: 'Too Many Requests',
        message:
          'Thao tác quá nhiều! Bạn đang gửi yêu cầu quá nhanh, vui lòng đợi vài giây rồi thử lại.',
        path: '/api/v1/quantitative/q1/increment',
      }),
    );
  });
});

describe('QuantitativeService (Personalized Health Limits & Warnings)', () => {
  const createQuantMockManager = (quantTask: any, profile: any) => {
    const progress = {
      id: 'dp-q',
      userId: quantTask.userId,
      progressDate: quantTask.taskDate,
      mainTaskPoints: 0,
      quantitativePoints: 0,
      eventVaultPoints: 0,
      isVaultUnlocked: false,
      completionRate: 0,
    };
    const createQueryBuilder = jest.fn((entity?: any) => ({
      insert: jest.fn().mockReturnThis(),
      into: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      orIgnore: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue(undefined),
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(
        entity?.name === 'DailyProgress' ? progress : quantTask,
      ),
    }));
    return {
      createQueryBuilder,
      findOne: jest.fn((entity: any) => {
        if (entity.name === 'UserProfile') return Promise.resolve(profile);
        if (entity.name === 'QuantitativeLog') return Promise.resolve(null);
        if (entity.name === 'DailyProgress') return Promise.resolve(progress);
        return Promise.resolve(null);
      }),
      find: jest.fn((entity: any) => {
        if (entity.name === 'QuantitativeTask') return Promise.resolve([quantTask]);
        return Promise.resolve([]);
      }),
      create: jest.fn((_entity: any, obj: any) => obj),
      save: jest.fn((_entity: any, obj: any) => Promise.resolve(obj)),
    };
  };

  it('should warn when reaching personalized water max and reject further increments above cap', async () => {
    const profile = {
      userId: 'u1',
      age: 21,
      weightKg: 42,
      activityLevel: ActivityLevel.SEDENTARY,
      bmiCategory: 'UNDERWEIGHT',
      targetWaterMl: 1500,
      targetSteps: 6000,
    }; // waterMaxMl = 2400
    const waterTask = {
      id: 'qw1',
      userId: 'u1',
      taskDate: '2026-12-14',
      metricType: 'WATER',
      currentValue: 2200,
      targetValue: 1500,
      unit: 'ml',
      stepIncrement: 200,
      maxPoints: 20,
      pointsEarned: 20,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const manager = createQuantMockManager(waterTask, profile);
    const service = new QuantitativeService(
      { transaction: (cb: any) => cb(manager) } as any,
      new ProgressService(),
    );

    const reachedRes = await service.incrementQuantitative('u1', 'qw1', 200);
    expect(reachedRes.task.currentValue).toBe(2400);
    expect(reachedRes.warningCode).toBe('WATER_LIMIT_REACHED');
    expect(reachedRes.warningMessage).toContain('2400 ml');

    await expect(service.incrementQuantitative('u1', 'qw1', 200)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('should allow walking past target and emit rest warning when crossing personalized threshold, then block past hard max', async () => {
    const profile = {
      userId: 'u1',
      age: 21,
      weightKg: 42,
      activityLevel: ActivityLevel.SEDENTARY,
      bmiCategory: 'UNDERWEIGHT',
      targetWaterMl: 1500,
      targetSteps: 6000,
    }; // stepsRestWarningThreshold = 10000, stepsHardMax = 16000
    const stepsTask = {
      id: 'qs1',
      userId: 'u1',
      taskDate: '2026-12-14',
      metricType: 'STEPS',
      currentValue: 9500,
      targetValue: 6000,
      unit: 'steps',
      stepIncrement: 500,
      maxPoints: 20,
      pointsEarned: 20,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const manager = createQuantMockManager(stepsTask, profile);
    const service = new QuantitativeService(
      { transaction: (cb: any) => cb(manager) } as any,
      new ProgressService(),
    );

    const warnRes = await service.incrementQuantitative('u1', 'qs1', 500);
    expect(warnRes.task.currentValue).toBe(10000);
    expect(warnRes.warningCode).toBe('STEPS_REST_RECOMMENDED');
    expect(warnRes.warningMessage).toContain('10000');

    stepsTask.currentValue = 16000;
    await expect(service.incrementQuantitative('u1', 'qs1', 500)).rejects.toThrow(
      BadRequestException,
    );
  });
});
