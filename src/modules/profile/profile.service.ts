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

    // 0. Compute age from birthDate if provided (in user's timezone calendar)
    let age = dto.age;
    if (dto.birthDate) {
      const [bYear, bMonth, bDay] = dto.birthDate.split('-').map(Number);
      const [cYear, cMonth, cDay] = zonedNow.dateStr.split('-').map(Number);
      if (!bYear || !bMonth || !bDay) {
        throw new BadRequestException('Ngày sinh không đúng định dạng YYYY-MM-DD');
      }
      let calculatedAge = cYear - bYear;
      if (cMonth < bMonth || (cMonth === bMonth && cDay < bDay)) {
        calculatedAge--;
      }
      if (calculatedAge < 12 || calculatedAge > 100) {
        throw new BadRequestException(
          'Độ tuổi theo dõi phù hợp là từ 12 đến 100 tuổi',
        );
      }
      age = calculatedAge;
    }
    if (!age) age = 22;
    if (age < 12 || age > 100) {
      throw new BadRequestException(
        'Độ tuổi theo dõi phù hợp là từ 12 đến 100 tuổi',
      );
    }

    // 1. Calculate BMI (Asian BMI 5 levels - WHO WPRO & VN MoH)
    const heightM = dto.heightCm / 100;
    const bmi = parseFloat((dto.weightKg / (heightM * heightM)).toFixed(1));

    let bmiCategory = 'NORMAL';
    if (bmi < 18.5) {
      bmiCategory = 'UNDERWEIGHT';
    } else if (bmi < 23.0) {
      bmiCategory = 'NORMAL';
    } else if (bmi < 25.0) {
      bmiCategory = 'OVERWEIGHT';
    } else if (bmi < 30.0) {
      bmiCategory = 'OBESE_I';
    } else {
      bmiCategory = 'OBESE_II';
    }

    // 2. Calculate BMR (Mifflin-St Jeor)
    let bmr = 10 * dto.weightKg + 6.25 * dto.heightCm - 5 * age;
    bmr += dto.gender === 'MALE' ? 5 : -161;
    bmr = Math.round(bmr);

    // 3. Calculate TDEE & Target Calories
    const multipliers: Record<string, number> = {
      SEDENTARY: 1.2,
      LIGHT: 1.375,
      MODERATE: 1.55,
      VERY_ACTIVE: 1.725,
    };
    const tdee = Math.round(bmr * (multipliers[dto.activityLevel] || 1.2));

    let targetCalories = tdee;
    if (bmiCategory === 'UNDERWEIGHT') targetCalories = tdee + 350;
    else if (bmiCategory === 'OVERWEIGHT') targetCalories = Math.max(bmr, tdee - 300);
    else if (bmiCategory === 'OBESE_I') targetCalories = Math.max(bmr, tdee - 400);
    else if (bmiCategory === 'OBESE_II') targetCalories = Math.max(bmr, tdee - 500);

    // 4. Target Water (35 ml/kg rounded to 100ml, clamped 1500..3500)
    const targetWaterMl = Math.min(
      3500,
      Math.max(1500, Math.round((dto.weightKg * 35) / 100) * 100),
    );

    // 5. Target Steps
    const stepGoals: Record<string, number> = {
      SEDENTARY: 6000,
      LIGHT: 8000,
      MODERATE: 10000,
      VERY_ACTIVE: 12000,
    };
    const targetSteps = stepGoals[dto.activityLevel] || 8000;

    const savedProfile = await this.dataSource.transaction(async (manager) => {
      let profile = await manager.findOne(UserProfile, { where: { userId } });
      const isInitialOnboarding = !profile;

      if (!profile) {
        profile = manager.create(UserProfile, { userId });
      }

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
      profile.bmi = bmi;
      profile.bmiCategory = bmiCategory;
      profile.bmr = bmr;
      profile.tdee = tdee;
      profile.targetCalories = targetCalories;
      profile.targetWaterMl = targetWaterMl;
      profile.targetSteps = targetSteps;
      profile.timezone = userTimezone;
      profile.healthMode = 'HEALTHY_NEUTRAL';

      const persisted = await manager.save(UserProfile, profile);

      // 6. Initialize tasks & progress atomically for effective biological date
      await this.taskInitService.initializeTasksForDate(
        manager,
        userId,
        persisted,
        effectiveDate,
        {
          applyMidDayRule: isInitialOnboarding,
          currentTimeStr: zonedNow.timeStr,
          dayBoundaryTime,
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
      wakeTime: profile.wakeTime,
      sleepTime: profile.sleepTime,
      workStartTime: profile.workStartTime,
      workEndTime: profile.workEndTime,
      bmi: profile.bmi,
      bmiCategory: profile.bmiCategory ?? null,
      targetCalories: profile.targetCalories ?? null,
      bmr: profile.bmr,
      tdee: profile.tdee,
      targetWaterMl: profile.targetWaterMl,
      targetSteps: profile.targetSteps,
      timezone: profile.timezone,
      preferences: profile.preferences,
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt,
      bmiClassification: this.classifyBmiAsia(profile.bmi),
    };
  }

  private classifyBmiAsia(bmi: number): { label: string; status: string } {
    if (bmi < 18.5) return { label: 'Thiếu cân', status: 'UNDERWEIGHT' };
    if (bmi < 23.0) return { label: 'Bình thường (Lý tưởng)', status: 'NORMAL' };
    if (bmi < 25.0) return { label: 'Thừa cân (Tiền béo phì)', status: 'OVERWEIGHT' };
    return { label: 'Béo phì', status: 'OBESE' };
  }
}
