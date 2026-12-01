import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { TIPOS_DE_FUENTE } from '../entities/strategy-objective.entity';

const FECHA = { regex: /^\d{4}-\d{2}-\d{2}$/, mensaje: 'La fecha va como AAAA-MM-DD.' };

export class FuenteDeResultadoDto {
    @ApiProperty({ enum: TIPOS_DE_FUENTE })
    @IsIn(TIPOS_DE_FUENTE as unknown as string[])
    tipo: (typeof TIPOS_DE_FUENTE)[number];

    @ApiPropertyOptional({ example: ['falabella'] })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(6)
    @IsString({ each: true })
    @MaxLength(20, { each: true })
    canales?: string[];

    @ApiPropertyOptional({ example: '2026-12-01' })
    @IsOptional()
    @Matches(FECHA.regex, { message: FECHA.mensaje })
    desde?: string;
}

export class ResultadoClaveDto {
    @ApiProperty({ example: 'Productos optimizados' })
    @IsString()
    @MinLength(2)
    @MaxLength(160)
    title: string;

    @ApiProperty({ example: 412 })
    @IsNumber()
    @Min(0)
    @Max(1e12)
    current: number;

    @ApiProperty({ example: 600 })
    @IsNumber()
    @Min(0.000001, { message: 'La meta tiene que ser mayor que cero.' })
    @Max(1e12)
    target: number;

    @ApiPropertyOptional({ example: 'productos' })
    @IsOptional()
    @IsString()
    @MaxLength(20)
    unit?: string;

    @ApiPropertyOptional({ description: 'Si se mide solo, de dónde sale el «vamos en»' })
    @IsOptional()
    @ValidateNested()
    @Type(() => FuenteDeResultadoDto)
    fuente?: FuenteDeResultadoDto;
}

export class ObjetivoDto {
    @ApiProperty({ example: 'Que los marketplaces sean el 40% de las ventas online' })
    @IsString()
    @MinLength(3)
    @MaxLength(200)
    title: string;

    @ApiPropertyOptional({ nullable: true })
    @ValidateIf((_, v) => v !== undefined && v !== null)
    @Matches(FECHA.regex, { message: FECHA.mensaje })
    dueDate?: string | null;

    @ApiProperty({ type: [ResultadoClaveDto] })
    @IsArray()
    @ArrayMaxSize(8)
    @ValidateNested({ each: true })
    @Type(() => ResultadoClaveDto)
    results: ResultadoClaveDto[];
}

export class EntenderObjetivoDto {
    @ApiProperty({ example: 'Llegar a 50 mil soles en ventas para el 31 de diciembre, 40 mil en Falabella' })
    @IsString()
    @MinLength(5)
    @MaxLength(1500)
    texto: string;
}

export class DecidirPropuestaDto {
    @ApiPropertyOptional({ description: 'Qué cambios se piden (obligatorio al devolverla)' })
    @IsOptional()
    @IsString()
    @MaxLength(1000)
    comentario?: string;
}

export class CrearProyectoDto {
    @ApiProperty({ example: 'Optimizar el catálogo en Falabella' })
    @IsString()
    @MinLength(3)
    @MaxLength(160)
    name: string;

    @ApiPropertyOptional({ nullable: true })
    @ValidateIf((_, v) => v !== undefined && v !== null)
    @IsUUID()
    ownerId?: string | null;

    @ApiPropertyOptional({ nullable: true })
    @ValidateIf((_, v) => v !== undefined && v !== null)
    @Matches(FECHA.regex, { message: FECHA.mensaje })
    startDate?: string | null;

    @ApiPropertyOptional({ nullable: true })
    @ValidateIf((_, v) => v !== undefined && v !== null)
    @Matches(FECHA.regex, { message: FECHA.mensaje })
    endDate?: string | null;
}

export class ActualizarProyectoDto extends PartialType(CrearProyectoDto) { }
