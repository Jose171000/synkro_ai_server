import { IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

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
