export enum UserRole {
  USER = 'USER',
  ADMIN = 'ADMIN',
}

export enum Gender {
  MALE = 'MALE',
  FEMALE = 'FEMALE',
  OTHER = 'OTHER',
}

export enum ActivityLevel {
  SEDENTARY = 'SEDENTARY',
  LIGHT = 'LIGHT',
  MODERATE = 'MODERATE',
  VERY_ACTIVE = 'VERY_ACTIVE',
}

export enum HealthMode {
  HEALTHY_NEUTRAL = 'HEALTHY_NEUTRAL',
  WEIGHT_LOSS = 'WEIGHT_LOSS',
  WEIGHT_GAIN = 'WEIGHT_GAIN',
  GYM = 'GYM',
}

export const DEFAULT_WORK_DAYS: number[] = [1, 2, 3, 4, 5, 6]; // Mon..Sat (1=Mon .. 7=Sun)

export interface UserPreferences {
  workDays?: number[];
  dailyBudgetVnd?: number | null;
  allergies?: string[];
  isVegetarian?: boolean;
  canCook?: boolean;
  hasChronicCondition?: boolean;
  chronicNote?: string | null;
  skipLunchNap?: boolean;
}

export enum BmiCategory {
  UNDERWEIGHT = 'UNDERWEIGHT',
  NORMAL = 'NORMAL',
  OVERWEIGHT = 'OVERWEIGHT',
  OBESE_I = 'OBESE_I',
  OBESE_II = 'OBESE_II',
}

export enum TaskCategory {
  MEAL = 'MEAL',
  SLEEP = 'SLEEP',
  EXERCISE = 'EXERCISE',
  REST = 'REST',
}

export enum TaskType {
  MAIN = 'MAIN',
  MINI_EVENT = 'MINI_EVENT',
}

export enum TaskStatus {
  UPCOMING = 'UPCOMING',
  ONGOING = 'ONGOING',
  COMPLETED = 'COMPLETED',
  MISSED = 'MISSED',
}

export enum TaskCheckType {
  EXACT_WINDOW = 'EXACT_WINDOW',
  BUFFER_WINDOW = 'BUFFER_WINDOW',
  MINI_EVENT = 'MINI_EVENT',
}

export enum QuantitativeMetricType {
  WATER = 'WATER',
  STEPS = 'STEPS',
}

export enum MessageTimeSlot {
  MORNING = 'MORNING',
  AFTERNOON = 'AFTERNOON',
  EVENING = 'EVENING',
  EARLY_MORNING = 'EARLY_MORNING',
  WORKING = 'WORKING',
  POST_SLEEP = 'POST_SLEEP',
  ALL = 'ALL',
}

export enum MessageCategory {
  INSPIRATION = 'INSPIRATION',
  HEALTH_TIP = 'HEALTH_TIP',
  REMINDER = 'REMINDER',
}
