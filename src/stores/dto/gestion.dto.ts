import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class CambiarGestionDto {
    @ApiProperty({ description: 'true: la gestiona la agencia; false: solo sincronización' })
    @IsBoolean()
    managed: boolean;
}

export class AsignarResponsableDto {
    @ApiProperty({ description: 'Cuenta de la persona del equipo' })
    @IsUUID()
    userId: string;

    @ApiPropertyOptional({ example: 'Marketplaces' })
    @IsOptional()
    @IsString()
    @MaxLength(60)
    area?: string;

    @ApiPropertyOptional({ description: 'Hacerlo el responsable principal' })
    @IsOptional()
    @IsBoolean()
    principal?: boolean;
}
