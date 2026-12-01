import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsIn, IsOptional, IsString, IsUUID } from 'class-validator';

export class RetiroMasivoDto {
    @ApiProperty({ enum: ['pause', 'remove'] })
    @IsIn(['pause', 'remove'])
    accion: 'pause' | 'remove';

    @ApiProperty({ type: [String], description: 'Cuentas de canal sobre las que actuar' })
    @IsArray()
    @ArrayNotEmpty()
    @IsUUID('all', { each: true })
    connectionIds: string[];

    @ApiPropertyOptional({ description: 'También los productos importados del canal' })
    @IsOptional()
    @IsBoolean()
    incluirImportados?: boolean;

    @ApiPropertyOptional({ type: [String] })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(5000)
    @IsUUID('all', { each: true })
    excluirProductIds?: string[];

    @ApiPropertyOptional({ description: 'WooCommerce: borrar sin pasar por la papelera' })
    @IsOptional()
    @IsBoolean()
    wooDefinitivo?: boolean;

    @ApiProperty({ description: 'El nombre de la tienda, escrito para confirmar' })
    @IsString()
    confirmacion: string;
}
