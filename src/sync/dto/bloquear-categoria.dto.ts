import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class BloquearCategoriaDto {
    @ApiProperty({ example: '717' })
    @Matches(/^\d{1,20}$/, { message: 'El código de la categoría son solo números' })
    categoryId: string;

    @ApiPropertyOptional()
    @IsOptional()
    @IsString()
    @MaxLength(400)
    path?: string;
}
