import {
  ActivityLevel,
  BmiCategory,
  Gender,
} from '../common/domain.enums';

export interface BmiClassification {
  status: BmiCategory;
  label: string;
}

export interface HealthMetricsInput {
  age: number;
  gender: Gender;
  heightCm: number;
  weightKg: number;
  activityLevel: ActivityLevel;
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
}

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

  let bmr = 10 * input.weightKg + 6.25 * input.heightCm - 5 * input.age;
  bmr += input.gender === Gender.MALE ? 5 : -161;
  bmr = Math.round(bmr);

  const multiplier = PAL_MULTIPLIERS[input.activityLevel] ?? 1.2;
  const tdee = Math.round(bmr * multiplier);

  let targetCalories = tdee;
  if (bmiCategory === BmiCategory.UNDERWEIGHT) {
    targetCalories = tdee + 350;
  } else if (bmiCategory === BmiCategory.OVERWEIGHT) {
    targetCalories = Math.max(bmr, tdee - 300);
  } else if (bmiCategory === BmiCategory.OBESE_I) {
    targetCalories = Math.max(bmr, tdee - 400);
  } else if (bmiCategory === BmiCategory.OBESE_II) {
    targetCalories = Math.max(bmr, tdee - 500);
  }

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
  };
}
