import {
  ActivityLevel,
  BmiCategory,
  Gender,
  HealthMode,
} from '../common/domain.enums';

export interface BmiClassification {
  status: BmiCategory;
  label: string;
}

export interface CalorieSplit {
  breakfast: number;
  lunch: number;
  dinner: number;
  snack: number;
}

export interface HealthMetricsInput {
  age: number;
  gender: Gender;
  heightCm: number;
  weightKg: number;
  activityLevel: ActivityLevel;
  healthMode?: HealthMode | string | null;
  hasChronicCondition?: boolean;
}

export interface HealthMetricsResult {
  bmi: number;
  bmiCategory: BmiCategory;
  bmiClassification: BmiClassification;
  bmr: number;
  tdee: number;
  targetCalories: number;
  targetWaterMl: number;
  targetSteps: number;
  recommendedHealthMode: HealthMode;
  effectiveHealthMode: HealthMode;
  medicalWarning: string | null;
  calorieSplit: CalorieSplit;
}

export const CHRONIC_MEDICAL_WARNING =
  'Do có bệnh lý nền mãn tính, hệ thống áp dụng chế độ Sống lành mạnh an toàn và khuyến nghị bạn tham khảo bác sĩ trước khi thay đổi chế độ ăn hoặc tập luyện.';

const PAL_MULTIPLIERS: Record<ActivityLevel, number> = {
  [ActivityLevel.SEDENTARY]: 1.2,
  [ActivityLevel.LIGHT]: 1.375,
  [ActivityLevel.MODERATE]: 1.55,
  [ActivityLevel.VERY_ACTIVE]: 1.725,
};

const STEP_GOALS: Record<ActivityLevel, number> = {
  [ActivityLevel.SEDENTARY]: 6000,
  [ActivityLevel.LIGHT]: 8000,
  [ActivityLevel.MODERATE]: 10000,
  [ActivityLevel.VERY_ACTIVE]: 12000,
};

/**
 * Recommend an appropriate HealthMode from Asian 5-tier BMI.
 */
export function recommendHealthMode(bmi: number): HealthMode {
  if (bmi < 18.5) {
    return HealthMode.WEIGHT_GAIN;
  }
  if (bmi < 23.0) {
    return HealthMode.HEALTHY_NEUTRAL;
  }
  return HealthMode.WEIGHT_LOSS;
}

/**
 * Apply medical safety lock when chronic condition is flagged.
 */
export function resolveEffectiveHealthMode(
  requestedMode?: HealthMode | string | null,
  hasChronicCondition?: boolean,
): {
  effectiveHealthMode: HealthMode;
  isSafetyLocked: boolean;
  medicalWarning: string | null;
} {
  if (hasChronicCondition) {
    return {
      effectiveHealthMode: HealthMode.HEALTHY_NEUTRAL,
      isSafetyLocked: true,
      medicalWarning: CHRONIC_MEDICAL_WARNING,
    };
  }

  const normalized =
    requestedMode === 'FAT_LOSS' ? HealthMode.WEIGHT_LOSS : requestedMode;
  const validModes = Object.values(HealthMode) as string[];
  const effectiveHealthMode =
    normalized && validModes.includes(normalized)
      ? (normalized as HealthMode)
      : HealthMode.HEALTHY_NEUTRAL;

  return {
    effectiveHealthMode,
    isSafetyLocked: false,
    medicalWarning: null,
  };
}

/**
 * Split daily target calories across main meals (and post-workout snack in GYM mode).
 */
export function calculateCalorieSplit(
  targetCalories: number,
  effectiveHealthMode: HealthMode = HealthMode.HEALTHY_NEUTRAL,
): CalorieSplit {
  if (effectiveHealthMode === HealthMode.GYM) {
    const breakfast = Math.round(targetCalories * 0.25);
    const lunch = Math.round(targetCalories * 0.35);
    const snack = Math.round(targetCalories * 0.15);
    const dinner = Math.max(0, targetCalories - breakfast - lunch - snack);
    return { breakfast, lunch, dinner, snack };
  }

  const breakfast = Math.round(targetCalories * 0.3);
  const lunch = Math.round(targetCalories * 0.4);
  const dinner = Math.max(0, targetCalories - breakfast - lunch);
  return { breakfast, lunch, dinner, snack: 0 };
}

/**
 * Classify BMI using WHO WPRO & Vietnam Ministry of Health 5-tier Asian thresholds.
 */
export function classifyBmiAsia(bmi: number): BmiClassification {
  if (bmi < 18.5) {
    return { status: BmiCategory.UNDERWEIGHT, label: 'Thiếu cân (Gầy)' };
  }
  if (bmi < 23.0) {
    return { status: BmiCategory.NORMAL, label: 'Bình thường (Cân đối)' };
  }
  if (bmi < 25.0) {
    return {
      status: BmiCategory.OVERWEIGHT,
      label: 'Tiền béo phì (Thừa cân)',
    };
  }
  if (bmi < 30.0) {
    return { status: BmiCategory.OBESE_I, label: 'Béo phì Độ I' };
  }
  return { status: BmiCategory.OBESE_II, label: 'Béo phì Độ II' };
}

/**
 * Resolve validated age (12..100) from optional birthDate (YYYY-MM-DD) or fallback age.
 */
export function resolveAgeFromProfileInput(
  birthDate: string | undefined,
  fallbackAge: number | undefined,
  currentDateStr: string,
): { ok: true; age: number } | { ok: false; message: string } {
  let age = fallbackAge;
  if (birthDate) {
    const [bYear, bMonth, bDay] = birthDate.split('-').map(Number);
    const [cYear, cMonth, cDay] = currentDateStr.split('-').map(Number);
    if (!bYear || !bMonth || !bDay) {
      return {
        ok: false,
        message: 'Ngày sinh không đúng định dạng YYYY-MM-DD',
      };
    }
    let calculatedAge = cYear - bYear;
    if (cMonth < bMonth || (cMonth === bMonth && cDay < bDay)) {
      calculatedAge--;
    }
    if (calculatedAge < 12 || calculatedAge > 100) {
      return {
        ok: false,
        message: 'Độ tuổi theo dõi phù hợp là từ 12 đến 100 tuổi',
      };
    }
    age = calculatedAge;
  }

  const resolvedAge = age ?? 22;
  if (resolvedAge < 12 || resolvedAge > 100) {
    return {
      ok: false,
      message: 'Độ tuổi theo dõi phù hợp là từ 12 đến 100 tuổi',
    };
  }
  return { ok: true, age: resolvedAge };
}

/**
 * Compute BMI, Mifflin-St Jeor BMR, TDEE, safe targetCalories (>= BMR), hydration & step goals.
 */
export function calculateHealthMetrics(
  input: HealthMetricsInput,
): HealthMetricsResult {
  const heightM = input.heightCm / 100;
  const bmi = parseFloat((input.weightKg / (heightM * heightM)).toFixed(1));
  const bmiClassification = classifyBmiAsia(bmi);
  const bmiCategory = bmiClassification.status;
  const recommendedHealthMode = recommendHealthMode(bmi);

  let bmr = 10 * input.weightKg + 6.25 * input.heightCm - 5 * input.age;
  bmr += input.gender === Gender.MALE ? 5 : -161;
  bmr = Math.round(bmr);

  const multiplier = PAL_MULTIPLIERS[input.activityLevel] ?? 1.2;
  const tdee = Math.round(bmr * multiplier);

  const safetyResolution = resolveEffectiveHealthMode(
    input.healthMode,
    input.hasChronicCondition,
  );
  const hasExplicitMode =
    input.healthMode !== undefined && input.healthMode !== null;

  let targetCalories = tdee;
  if (safetyResolution.isSafetyLocked) {
    targetCalories = tdee;
  } else if (hasExplicitMode) {
    switch (safetyResolution.effectiveHealthMode) {
      case HealthMode.WEIGHT_LOSS:
        targetCalories = Math.max(bmr, tdee - 400);
        break;
      case HealthMode.WEIGHT_GAIN:
        targetCalories = tdee + 350;
        break;
      case HealthMode.GYM:
        targetCalories = bmi < 25.0 ? tdee + 200 : tdee;
        break;
      case HealthMode.HEALTHY_NEUTRAL:
      default:
        targetCalories = tdee;
        break;
    }
  } else {
    // Legacy compatibility when healthMode is omitted
    if (bmiCategory === BmiCategory.UNDERWEIGHT) {
      targetCalories = tdee + 350;
    } else if (bmiCategory === BmiCategory.OVERWEIGHT) {
      targetCalories = Math.max(bmr, tdee - 300);
    } else if (bmiCategory === BmiCategory.OBESE_I) {
      targetCalories = Math.max(bmr, tdee - 400);
    } else if (bmiCategory === BmiCategory.OBESE_II) {
      targetCalories = Math.max(bmr, tdee - 500);
    }
  }

  const effectiveHealthMode = hasExplicitMode || safetyResolution.isSafetyLocked
    ? safetyResolution.effectiveHealthMode
    : recommendedHealthMode;

  const calorieSplit = calculateCalorieSplit(
    targetCalories,
    safetyResolution.isSafetyLocked
      ? HealthMode.HEALTHY_NEUTRAL
      : hasExplicitMode
        ? safetyResolution.effectiveHealthMode
        : HealthMode.HEALTHY_NEUTRAL,
  );

  const targetWaterMl = Math.min(
    3500,
    Math.max(1500, Math.round((input.weightKg * 35) / 100) * 100),
  );
  const targetSteps = STEP_GOALS[input.activityLevel] ?? 8000;

  return {
    bmi,
    bmiCategory,
    bmiClassification,
    bmr,
    tdee,
    targetCalories,
    targetWaterMl,
    targetSteps,
    recommendedHealthMode,
    effectiveHealthMode,
    medicalWarning: safetyResolution.medicalWarning,
    calorieSplit,
  };
}

export interface QuantitativeSafetyLimits {
  waterMaxMl: number;
  waterWarningThresholdMl: number;
  stepsRestWarningThreshold: number;
  stepsHardMax: number;
}

export interface QuantitativeSafetyInput {
  age?: number | null;
  weightKg?: number | null;
  activityLevel?: ActivityLevel | string | null;
  bmiCategory?: BmiCategory | string | null;
  healthMode?: HealthMode | string | null;
  hasChronicCondition?: boolean | null;
  targetWaterMl?: number | null;
  targetSteps?: number | null;
}

const STEPS_REST_BASE_BY_ACTIVITY: Record<ActivityLevel, number> = {
  [ActivityLevel.SEDENTARY]: 12000,
  [ActivityLevel.LIGHT]: 15000,
  [ActivityLevel.MODERATE]: 18000,
  [ActivityLevel.VERY_ACTIVE]: 22000,
};

function roundToStep(value: number, step: number): number {
  return Math.round(value / step) * step;
}

function ceilToStep(value: number, step: number): number {
  return Math.ceil(value / step) * step;
}

/**
 * Compute personalized daily safety limits & rest warnings for water intake and walking steps
 * based on the user's weight, age, BMI tier, activity level, health mode, and chronic condition flag.
 */
export function calculateQuantitativeSafetyLimits(
  input: QuantitativeSafetyInput,
): QuantitativeSafetyLimits {
  const age = input.age && input.age >= 12 ? input.age : 22;
  const weightKg = input.weightKg && input.weightKg >= 20 ? input.weightKg : 60;
  const activityLevel = (Object.values(ActivityLevel) as string[]).includes(
    String(input.activityLevel ?? ''),
  )
    ? (input.activityLevel as ActivityLevel)
    : ActivityLevel.LIGHT;
  const bmiCategory = (Object.values(BmiCategory) as string[]).includes(
    String(input.bmiCategory ?? ''),
  )
    ? (input.bmiCategory as BmiCategory)
    : BmiCategory.NORMAL;
  const hasChronicCondition = Boolean(input.hasChronicCondition);
  const { effectiveHealthMode } = resolveEffectiveHealthMode(
    input.healthMode,
    hasChronicCondition,
  );

  const fallbackWaterTarget = Math.min(
    3500,
    Math.max(1500, Math.round((weightKg * 35) / 100) * 100),
  );
  const targetWaterMl =
    input.targetWaterMl && input.targetWaterMl > 0
      ? input.targetWaterMl
      : fallbackWaterTarget;

  const fallbackStepsTarget = STEP_GOALS[activityLevel] ?? 8000;
  const targetSteps =
    input.targetSteps && input.targetSteps > 0
      ? input.targetSteps
      : fallbackStepsTarget;

  // --- Water daily safety limit (strict cap to prevent hyponatremia / fluid overload) ---
  const isHighHydrationActivity =
    !hasChronicCondition &&
    (activityLevel === ActivityLevel.VERY_ACTIVE ||
      effectiveHealthMode === HealthMode.GYM);

  const waterFloorMax = ceilToStep(
    targetWaterMl + (hasChronicCondition ? 200 : 400),
    200,
  );
  const waterCeilingBase = hasChronicCondition
    ? 2800
    : age >= 65 || age < 16
      ? 3400
      : isHighHydrationActivity
        ? 4600
        : 4200;
  const effectiveWaterCeiling = Math.max(waterFloorMax, waterCeilingBase);

  const waterFromWeight =
    roundToStep(weightKg * (hasChronicCondition ? 42 : 55), 200) +
    (isHighHydrationActivity ? 200 : 0);

  const waterMaxMl = Math.min(
    effectiveWaterCeiling,
    Math.max(waterFloorMax, waterFromWeight),
  );
  const waterWarningThresholdMl = Math.max(targetWaterMl, waterMaxMl - 400);

  // --- Walking steps safety thresholds (looser limit, with rest warning when too high) ---
  let rawRestThreshold = STEPS_REST_BASE_BY_ACTIVITY[activityLevel] ?? 15000;
  if (effectiveHealthMode === HealthMode.GYM && !hasChronicCondition) {
    rawRestThreshold += 2000;
  }

  if (hasChronicCondition) {
    rawRestThreshold = Math.min(rawRestThreshold, targetSteps + 3000);
  } else {
    if (bmiCategory === BmiCategory.OBESE_II) {
      rawRestThreshold *= 0.75;
    } else if (
      bmiCategory === BmiCategory.OBESE_I ||
      bmiCategory === BmiCategory.UNDERWEIGHT
    ) {
      rawRestThreshold *= 0.85;
    }
    if (age >= 60 || age < 16) {
      rawRestThreshold *= 0.85;
    }
  }

  const stepsFloor = ceilToStep(targetSteps + 2000, 500);
  const stepsRestWarningThreshold = Math.max(
    stepsFloor,
    roundToStep(rawRestThreshold, 500),
  );

  const stepsHardMax = hasChronicCondition
    ? stepsRestWarningThreshold + 2000
    : Math.min(
        35000,
        Math.max(
          stepsRestWarningThreshold + 6000,
          roundToStep(stepsRestWarningThreshold * 1.4, 500),
        ),
      );

  return {
    waterMaxMl,
    waterWarningThresholdMl,
    stepsRestWarningThreshold,
    stepsHardMax,
  };
}

/**
 * Convenience helper to compute quantitative safety limits from a UserProfile entity (or null).
 */
export function computeProfileQuantitativeLimits(
  profile: {
    age?: number | null;
    weightKg?: number | null;
    activityLevel?: ActivityLevel | string | null;
    bmiCategory?: BmiCategory | string | null;
    healthMode?: HealthMode | string | null;
    targetWaterMl?: number | null;
    targetSteps?: number | null;
    preferences?: { hasChronicCondition?: boolean } | null;
  } | null | undefined,
  fallbackTargets?: { targetWaterMl?: number; targetSteps?: number },
): QuantitativeSafetyLimits {
  return calculateQuantitativeSafetyLimits({
    age: profile?.age,
    weightKg: profile?.weightKg,
    activityLevel: profile?.activityLevel,
    bmiCategory: profile?.bmiCategory,
    healthMode: profile?.healthMode,
    hasChronicCondition: profile?.preferences?.hasChronicCondition,
    targetWaterMl: profile?.targetWaterMl ?? fallbackTargets?.targetWaterMl,
    targetSteps: profile?.targetSteps ?? fallbackTargets?.targetSteps,
  });
}
