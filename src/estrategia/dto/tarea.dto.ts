import { ApiPropertyOptional, ApiProperty, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { EJECUTORES, ESTADOS_DE_TAREA, LADOS } from '../entities/strategy-task.entity';
import type { Ejecutor, EstadoDeTarea, LadoDeTarea } from '../entities/strategy-task.entity';

export class CrearTareaDto {
    @ApiProperty({ example: 'Publicar 20 productos nuevos' })
    @IsString()
    @MinLength(3)
    @MaxLength(160)
    title: string;

    @ApiPropertyOptional({ description: 'La ve el cliente' })
    @IsOptional()
    @IsString()
    @MaxLength(4000)
    description?: string;

    @ApiPropertyOptional({ description: 'Solo la ve la agencia' })
    @IsOptional()
    @IsString()
    @MaxLength(4000)
    internalNote?: string;

    @ApiPropertyOptional({ enum: ESTADOS_DE_TAREA })
    @IsOptional()
    @IsIn(ESTADOS_DE_TAREA as unknown as string[])
    status?: EstadoDeTarea;

    @ApiPropertyOptional({ enum: LADOS })
    @IsOptional()
    @IsIn(LADOS as unknown as string[])
    side?: LadoDeTarea;

    @ApiPropertyOptional({ description: 'Sin enviarlo, lo del equipo va al responsable principal; null = Synkro', nullable: true })
    @ValidateIf((_, v) => v !== undefined && v !== null)
    @IsUUID()
    assigneeId?: string | null;

    @ApiPropertyOptional({ description: 'Proyecto de la tienda al que pertenece', nullable: true })
    @ValidateIf((_, v) => v !== undefined && v !== null)
    @IsUUID()
    projectId?: string | null;

    @ApiPropertyOptional({ enum: EJECUTORES })
    @IsOptional()
    @IsIn(EJECUTORES as unknown as string[])
    executor?: Ejecutor;

    @ApiPropertyOptional({ example: '2026-12-15', nullable: true })
    @ValidateIf((_, v) => v !== undefined && v !== null)
    @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'La fecha va como AAAA-MM-DD.' })
    dueDate?: string | null;

    @ApiPropertyOptional()
    @IsOptional()
    @IsBoolean()
    visibleToClient?: boolean;

    @ApiPropertyOptional()
    @IsOptional()
    @IsBoolean()
    needsConfirmation?: boolean;
}

export class ActualizarTareaDto extends PartialType(CrearTareaDto) { }

export class RevisarTareaDto {
    @ApiProperty({ description: 'true: aprobar; false: pedir cambios' })
    @IsBoolean()
    aprobar: boolean;

    @ApiPropertyOptional({ description: 'Obligatorio al pedir cambios' })
    @IsOptional()
    @IsString()
    @MaxLength(2000)
    comentario?: string;
}
