import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  ActivityLevel,
  Gender,
  HealthMode,
} from '../../../common/domain.enums';

export class UserPreferencesDto {
  @IsOptional()
  @IsArray({ message: 'Danh sách ngày làm việc phải là mảng' })
  @ArrayUnique({ message: 'Ngày làm việc không được trùng lặp' })
  @ArrayMaxSize(7)
  @IsInt({ each: true, message: 'Ngày làm việc phải là số nguyên 1..7' })
  @Min(1, { each: true })
  @Max(7, { each: true })
  workDays?: number[];

  @IsOptional()
  @IsNumber({}, { message: 'Ngân sách ăn uống phải là số' })
  @Min(0, { message: 'Ngân sách không được âm' })
  @Max(10000000, { message: 'Ngân sách vượt quá giới hạn hợp lệ' })
  dailyBudgetVnd?: number | null;

  @IsOptional()
  @IsArray({ message: 'Danh sách dị ứng phải là mảng' })
  @ArrayMaxSize(15, { message: 'Tối đa 15 mục dị ứng' })
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  allergies?: string[];

  @IsOptional()
  @IsBoolean()
  isVegetarian?: boolean;

  @IsOptional()
  @IsBoolean()
  canCook?: boolean;

  @IsOptional()
  @IsBoolean()
  hasChronicCondition?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  chronicNote?: string | null;

  @IsOptional()
  @IsBoolean()
  skipLunchNap?: boolean;
}

export class CreateProfileDto {
  @IsOptional()
  @IsString()
  birthDate?: string; // YYYY-MM-DD

  @IsOptional()
  @IsInt({ message: 'Tuổi phải là số nguyên' })
  @Min(12, { message: 'Tuổi tối thiểu là 12' })
  @Max(100, { message: 'Tuổi tối đa là 100' })
  age?: number;

  @IsEnum(Gender, { message: 'Giới tính không hợp lệ' })
  gender: Gender;

  @IsNumber({}, { message: 'Chiều cao phải là số' })
  @Min(50, { message: 'Chiều cao tối thiểu là 50 cm' })
  @Max(250, { message: 'Chiều cao tối đa là 250 cm' })
  heightCm: number;

  @IsNumber({}, { message: 'Cân nặng phải là số' })
  @Min(20, { message: 'Cân nặng tối thiểu là 20 kg' })
  @Max(300, { message: 'Cân nặng tối đa là 300 kg' })
  weightKg: number;

  @IsEnum(ActivityLevel, {
    message: 'Mức độ vận động không hợp lệ',
  })
  activityLevel: ActivityLevel;

  @IsString()
  @Matches(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/, {
    message: 'Giờ thức dậy phải có định dạng HH:mm',
  })
  wakeTime: string;

  @IsString()
  @Matches(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/, {
    message: 'Giờ đi ngủ phải có định dạng HH:mm',
  })
  sleepTime: string;

  @IsOptional()
  @IsString()
  @Matches(/^$|^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/, {
    message: 'Giờ bắt đầu làm việc phải có định dạng HH:mm',
  })
  workStartTime?: string;

  @IsOptional()
  @IsString()
  @Matches(/^$|^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/, {
    message: 'Giờ tan ca phải có định dạng HH:mm',
  })
  workEndTime?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @IsOptional()
  @IsEnum(HealthMode, { message: 'Chế độ mục tiêu không hợp lệ' })
  healthMode?: HealthMode;

  @IsOptional()
  @ValidateNested()
  @Type(() => UserPreferencesDto)
  preferences?: UserPreferencesDto;
}
