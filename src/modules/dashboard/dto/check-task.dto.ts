import { IsOptional, IsDateString, IsString, MaxLength } from 'class-validator';

export class CheckTaskDto {
  @IsOptional()
  @IsDateString({}, { message: 'clientTime phải là định dạng ISO timestamp' })
  clientTime?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  clientEventId?: string;
}
