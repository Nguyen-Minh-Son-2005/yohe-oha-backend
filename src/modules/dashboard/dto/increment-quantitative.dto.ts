import { IsOptional, IsInt, Min, IsString, MaxLength } from 'class-validator';

export class IncrementQuantitativeDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  clientEventId?: string;
}
