import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class CambiarGestionDto {
    @ApiProperty({ description: 'true: la gestiona la agencia; false: solo sincronización' })
    @IsBoolean()
    managed: boolean;
}

export class GestionEnLoteDto {
    @ApiProperty({ type: [String], description: 'Las tiendas seleccionadas' })
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(200)
    @IsUUID(undefined, { each: true })
    storeIds: string[];

    @ApiPropertyOptional({ description: 'Pasarlas a gestión (true) o a solo sincronización (false)' })
    @IsOptional()
    @IsBoolean()
    managed?: boolean;

    @ApiPropertyOptional({ description: 'Responsable que se asigna a todas' })
    @IsOptional()
    @IsUUID()
    userId?: string;

    @ApiPropertyOptional()
    @IsOptional()
    @IsString()
    @MaxLength(60)
    area?: string;

    @ApiPropertyOptional({ description: 'Hacerlo el principal en todas' })
    @IsOptional()
    @IsBoolean()
    principal?: boolean;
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
