import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Max, MaxLength, Min, ValidateIf } from 'class-validator';

/** Un proyecto de pago único de una tienda. */
export class CreateStoreProjectDto {
    @ApiPropertyOptional({ example: 'Página web' })
    @IsString()
    @IsNotEmpty()
    @MaxLength(120)
    name: string;

    @ApiPropertyOptional({ example: 1500 })
    @IsNumber()
    @Min(0.01)
    amount: number;

    @ApiPropertyOptional({ description: 'El monto ya incluye IGV (false: se suma aparte)' })
    @IsOptional()
    @IsBoolean()
    includesIgv?: boolean;

    @ApiPropertyOptional({ example: 50, description: 'Porcentaje que se paga al inicio (100 = todo)' })
    @IsOptional()
    @IsNumber()
    @Min(0)
    @Max(100)
    upfrontPercent?: number;

    @ApiPropertyOptional({ nullable: true, description: 'Fecha del primer pago (YYYY-MM-DD)' })
    @IsOptional()
    @ValidateIf((_, v) => v !== null)
    @IsDateString()
    startDate?: string | null;

    @ApiPropertyOptional({ example: 45 })
    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(500)
    businessDays?: number;

    @ApiPropertyOptional({ nullable: true, description: 'Fecha límite a mano; null = se calcula' })
    @IsOptional()
    @ValidateIf((_, v) => v !== null)
    @IsDateString()
    dueDate?: string | null;

    @ApiPropertyOptional({ nullable: true })
    @IsOptional()
    @ValidateIf((_, v) => v !== null)
    @IsDateString()
    deliveredAt?: string | null;

    @ApiPropertyOptional({ nullable: true })
    @IsOptional()
    @ValidateIf((_, v) => v !== null)
    @IsString()
    @MaxLength(2000)
    notes?: string | null;
}

export class UpdateStoreProjectDto extends PartialType(CreateStoreProjectDto) { }
