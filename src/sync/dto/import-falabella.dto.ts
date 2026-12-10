import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { ManualVariantGroupDto } from './manual-variant-group.dto';

/** Intercorp: qué hacer con un producto de Intercorp al importarlo (ver intercorp/relaciones-intercorp.ts). */
export class RelacionIntercorpDto {
    @ApiProperty({ description: 'Id del producto en Intercorp.' })
    @IsString()
    @MaxLength(80)
    externalId: string;

    @ApiProperty({ enum: ['enlazar', 'crear', 'omitir'], description: 'enlazar: con el producto de Synkro de ese SKU. crear: producto nuevo (con ese SKU o, vacío, con el UPC). omitir: no se importa.' })
    @IsIn(['enlazar', 'crear', 'omitir'])
    accion: 'enlazar' | 'crear' | 'omitir';

    @ApiProperty({ required: false })
    @IsOptional()
    @IsString()
    @MaxLength(120)
    sku?: string | null;
}

export class ImportFalabellaDto {
    @ApiProperty({
        type: [ManualVariantGroupDto],
        required: false,
        description:
            'Familias de variantes que la persona estructuró a mano en la vista previa. Se agrupan en el mismo paso que la importación, ' +
            'sobre los productos que esa importación crea o enlaza.',
    })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(200)
    @ValidateNested({ each: true })
    @Type(() => ManualVariantGroupDto)
    gruposManuales?: ManualVariantGroupDto[];

    @ApiProperty({ type: [RelacionIntercorpDto], required: false, description: 'Solo Intercorp: la relación de cada producto con uno de Synkro.' })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(5000)
    @ValidateNested({ each: true })
    @Type(() => RelacionIntercorpDto)
    relacionesIntercorp?: RelacionIntercorpDto[];
}

export class GuardarUpcDto {
    @ApiPropertyOptional({ description: 'Código de barras (8 a 14 números). Vacío o null para que Synkro lo busque o lo cree.' })
    @IsOptional()
    @IsString()
    @MaxLength(40)
    upc?: string | null;
}
