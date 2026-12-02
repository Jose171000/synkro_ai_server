import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

export class NuevoMensajeDto {
    @IsOptional()
    @IsString()
    @MaxLength(160)
    title?: string;

    @IsString()
    @MinLength(1)
    @MaxLength(4000)
    body: string;

    /** Si responde a otro mensaje. */
    @IsOptional()
    @IsUUID()
    parentId?: string;
}

export class NuevoDocumentoDto {
    @IsString()
    @MinLength(1)
    @MaxLength(160)
    title: string;

    @IsString()
    @MaxLength(500)
    url: string;
}

export class PuntoDeColinaDto {
    @IsString()
    @MinLength(1)
    @MaxLength(60)
    label: string;

    @IsInt()
    @Min(0)
    @Max(100)
    position: number;
}

export class ColinaDto {
    @IsArray()
    @ArrayMaxSize(6)
    @ValidateNested({ each: true })
    @Type(() => PuntoDeColinaDto)
    puntos: PuntoDeColinaDto[];
}
