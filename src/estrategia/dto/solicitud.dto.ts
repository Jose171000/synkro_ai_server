import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ESTADOS_DE_SOLICITUD, TIPOS_GESTIONADA, TIPOS_SOLO_SYNC, URGENCIAS } from '../entities/strategy-request.entity';
import type { EstadoDeSolicitud, Urgencia } from '../entities/strategy-request.entity';

const TIPOS = [...new Set([...Object.keys(TIPOS_GESTIONADA), ...Object.keys(TIPOS_SOLO_SYNC)])];

export class CrearSolicitudDto {
    @ApiProperty({ enum: TIPOS })
    @IsIn(TIPOS)
    type: string;

    @ApiProperty({ example: 'Agregar 20 productos nuevos' })
    @IsString()
    @MinLength(3)
    @MaxLength(160)
    title: string;

    @ApiProperty()
    @IsString()
    @MinLength(3)
    @MaxLength(4000)
    description: string;

    @ApiPropertyOptional({ enum: URGENCIAS })
    @IsOptional()
    @IsIn(URGENCIAS as unknown as string[])
    urgency?: Urgencia;
}

export class ResponderSolicitudDto {
    @ApiProperty({ enum: ESTADOS_DE_SOLICITUD })
    @IsIn(ESTADOS_DE_SOLICITUD as unknown as string[])
    status: EstadoDeSolicitud;

    @ApiPropertyOptional({ description: 'Lo que se le contesta a quien la pidió' })
    @IsOptional()
    @IsString()
    @MaxLength(2000)
    response?: string;
}
