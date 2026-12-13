import { IsOptional, IsInt, Min, Max, IsString, MaxLength } from 'class-validator';

export class IncrementQuantitativeDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20000, { message: 'amount tối đa mỗi lần là 20000' })
  amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  clientEventId?: string;
}
