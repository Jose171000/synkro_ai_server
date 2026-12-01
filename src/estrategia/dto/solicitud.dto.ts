import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsObject, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { ESTADOS_DE_SOLICITUD, TIPOS_GESTIONADA, TIPOS_SOLO_SYNC, URGENCIAS } from '../entities/strategy-request.entity';
import type { EstadoDeSolicitud, Urgencia } from '../entities/strategy-request.entity';

const TIPOS = [...new Set([...Object.keys(TIPOS_GESTIONADA), ...Object.keys(TIPOS_SOLO_SYNC)])];

export class CrearSolicitudDto {
    @ApiProperty({ enum: TIPOS })
    @IsIn(TIPOS)
    type: string;

    @ApiPropertyOptional({ example: 'Agregar 20 productos nuevos', description: 'Obligatorio si no se mandan `data`' })
    @IsOptional()
    @IsString()
    @MinLength(3)
    @MaxLength(160)
    title?: string;

    @ApiPropertyOptional({ description: 'Obligatorio si no se mandan `data`' })
    @IsOptional()
    @IsString()
    @MinLength(3)
    @MaxLength(4000)
    description?: string;

    @ApiPropertyOptional({ description: 'Los campos del tipo (tienda gestionada): se comprueban contra su esquema' })
    @IsOptional()
    @IsObject()
    data?: Record<string, unknown>;

    @ApiPropertyOptional({ enum: URGENCIAS })
    @IsOptional()
    @IsIn(URGENCIAS as unknown as string[])
    urgency?: Urgencia;
}

export class MensajeDeChatDto {
    @ApiProperty({ enum: ['usuario', 'asistente'] })
    @IsIn(['usuario', 'asistente'])
    rol: 'usuario' | 'asistente';

    @ApiProperty()
    @IsString()
    @MaxLength(2000)
    texto: string;
}

export class ChatDeSolicitudDto {
    @ApiProperty({ type: [MensajeDeChatDto], description: 'La conversación hasta ahora; el último es de la persona' })
    @IsArray()
    @ArrayMaxSize(24)
    @ValidateNested({ each: true })
    @Type(() => MensajeDeChatDto)
    mensajes: MensajeDeChatDto[];

    @ApiPropertyOptional({ description: 'El tipo detectado hasta ahora' })
    @IsOptional()
    @IsString()
    @MaxLength(30)
    tipo?: string;

    @ApiPropertyOptional({ description: 'Lo que ya se sabe de la solicitud (incluidas las fotos subidas)' })
    @IsOptional()
    @IsObject()
    datos?: Record<string, unknown>;
}

export class ConvertirSolicitudDto {
    @ApiProperty({ description: 'El proyecto de la tienda al que pasa el pendiente de la solicitud' })
    @IsUUID()
    projectId: string;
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
