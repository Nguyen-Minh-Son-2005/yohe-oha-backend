import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import { CACHE_MANAGER, type Cache } from '@nestjs/cache-manager';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { UserProfile } from '../../entities/user-profile.entity';
import { SystemConfig } from '../../entities/system-config.entity';
import { CreateProfileDto } from './dto/create-profile.dto';
import { TaskInitService } from '../task-init/task-init.service';
import {
  CACHE_KEYS,
  CACHE_TTL_MS,
  getOrSetCache,
  loadCachedTimeConfigs,
  setCacheValue,
} from '../../common/cache-keys';
import {
  getEffectiveDate,
  getZonedClock,
  isValidTimeZone,
} from '../../common/time.utils';
import { HealthMode } from '../../common/domain.enums';
import {
  calculateCalorieSplit,
  calculateHealthMetrics,
  classifyBmiAsia,
  recommendHealthMode,
  resolveAgeFromProfileInput,
  resolveEffectiveHealthMode,
} from '../../domain/health-metrics.calculator';
import { normalizeUserPreferences } from '../../domain/schedule.planner';

@Injectable()
export class ProfileService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(UserProfile)
    private readonly profileRepository: Repository<UserProfile>,
    @InjectRepository(SystemConfig)
    private readonly configRepository: Repository<SystemConfig>,
    private readonly taskInitService: TaskInitService,
    @Optional()
    @Inject(CACHE_MANAGER)
    private readonly cacheManager?: Cache,
  ) {}

  async createOrUpdateProfile(userId: string, dto: CreateProfileDto) {
    const now = new Date();
    const { dayBoundaryTime, defaultTimezone } = await loadCachedTimeConfigs(
      this.configRepository.manager,
      this.cacheManager,
    );
    const userTimezone = isValidTimeZone(dto.timezone)
      ? dto.timezone!
      : defaultTimezone;

    const zonedNow = getZonedClock(now, userTimezone);
    const effectiveDate = getEffectiveDate(now, userTimezone, dayBoundaryTime);

    const ageResult = resolveAgeFromProfileInput(
      dto.birthDate,
      dto.age,
      zonedNow.dateStr,
    );
    if (!ageResult.ok) {
      throw new BadRequestException(ageResult.message);
    }
    const age = ageResult.age;

    const savedProfile = await this.dataSource.transaction(async (manager) => {
      let profile = await manager.findOne(UserProfile, { where: { userId } });
      const isInitialOnboarding = !profile;

      if (!profile) {
        profile = manager.create(UserProfile, { userId });
      }

      const mergedPrefs = normalizeUserPreferences(
        Object.assign({}, profile.preferences, dto.preferences),
      );

      const requestedMode =
        dto.healthMode ??
        (isInitialOnboarding || !profile.healthMode
          ? HealthMode.HEALTHY_NEUTRAL
          : profile.healthMode);

      const metrics = calculateHealthMetrics({
        age,
        gender: dto.gender,
        heightCm: dto.heightCm,
        weightKg: dto.weightKg,
        activityLevel: dto.activityLevel,
        healthMode:
          dto.healthMode !== undefined || mergedPrefs.hasChronicCondition
            ? requestedMode
            : undefined,
        hasChronicCondition: mergedPrefs.hasChronicCondition,
      });

      profile.birthDate = dto.birthDate || profile.birthDate;
      profile.age = age;
      profile.gender = dto.gender;
      profile.heightCm = dto.heightCm;
      profile.weightKg = dto.weightKg;
      profile.activityLevel = dto.activityLevel;
      profile.wakeTime = dto.wakeTime;
      profile.sleepTime = dto.sleepTime;
      profile.workStartTime = dto.workStartTime ?? '';
      profile.workEndTime = dto.workEndTime ?? '';
      profile.bmi = metrics.bmi;
      profile.bmiCategory = metrics.bmiCategory;
      profile.bmr = metrics.bmr;
      profile.tdee = metrics.tdee;
      profile.targetCalories = metrics.targetCalories;
      profile.targetWaterMl = metrics.targetWaterMl;
      profile.targetSteps = metrics.targetSteps;
      profile.timezone = userTimezone;
      profile.preferences = Object.assign(
        {},
        profile.preferences,
        mergedPrefs,
      );
      profile.healthMode = mergedPrefs.hasChronicCondition
        ? HealthMode.HEALTHY_NEUTRAL
        : (requestedMode as HealthMode);

      const persisted = await manager.save(UserProfile, profile);

      // Initialize tasks & progress atomically for effective biological date
      await this.taskInitService.initializeTasksForDate(
        manager,
        userId,
        persisted,
        effectiveDate,
        {
          applyMidDayRule: isInitialOnboarding,
          currentTimeStr: zonedNow.timeStr,
          dayBoundaryTime,
          syncExistingOnUpdate: !isInitialOnboarding,
        },
      );

      return persisted;
    });

    await setCacheValue(
      this.cacheManager,
      CACHE_KEYS.profileByUser(userId),
      savedProfile,
      CACHE_TTL_MS.PROFILE,
    );

    return {
      message: 'Lưu hồ sơ cá nhân và khởi tạo hành trình thành công',
      profile: this.toProfileResponse(savedProfile),
    };
  }

  async getProfile(userId: string) {
    const profile = await getOrSetCache(
      this.cacheManager,
      CACHE_KEYS.profileByUser(userId),
      CACHE_TTL_MS.PROFILE,
      () => this.profileRepository.findOne({ where: { userId } }),
    );
    if (!profile) {
      return { profile: null };
    }
    return {
      profile: this.toProfileResponse(profile),
    };
  }

  private toProfileResponse(profile: UserProfile) {
    const normalizedPrefs = normalizeUserPreferences(profile.preferences);
    const safety = resolveEffectiveHealthMode(
      profile.healthMode,
      normalizedPrefs.hasChronicCondition,
    );
    const resolvedCalories = profile.targetCalories ?? profile.tdee ?? 2000;

    return {
      id: profile.id,
      userId: profile.userId,
      birthDate: profile.birthDate ?? null,
      age: profile.age,
      gender: profile.gender,
      heightCm: profile.heightCm,
      weightKg: profile.weightKg,
      activityLevel: profile.activityLevel,
      healthMode: profile.healthMode,
      recommendedHealthMode: recommendHealthMode(profile.bmi),
      medicalWarning: safety.medicalWarning,
      wakeTime: profile.wakeTime,
      sleepTime: profile.sleepTime,
      workStartTime: profile.workStartTime,
      workEndTime: profile.workEndTime,
      bmi: profile.bmi,
      bmiCategory: profile.bmiCategory ?? null,
      targetCalories: profile.targetCalories ?? null,
      calorieSplit: calculateCalorieSplit(
        resolvedCalories,
        safety.effectiveHealthMode,
      ),
      bmr: profile.bmr,
      tdee: profile.tdee,
      targetWaterMl: profile.targetWaterMl,
      targetSteps: profile.targetSteps,
      timezone: profile.timezone,
      preferences: Object.assign({}, profile.preferences, normalizedPrefs),
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt,
      bmiClassification: classifyBmiAsia(profile.bmi),
    };
  }
}
