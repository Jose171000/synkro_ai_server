import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class ConnectIntercorpDto {
    @ApiProperty({ description: 'Correo con el que se entra al Seller Center de Intercorp (sellercenter.intercorpretail.pe). Mejor un usuario creado solo para Synkro.' })
    @IsEmail({}, { message: 'Escribe un correo válido.' })
    @MaxLength(200)
    email: string;

    @ApiProperty({ description: 'Contraseña de ese usuario. Se guarda cifrada y nunca se devuelve.' })
    @IsString()
    @IsNotEmpty({ message: 'Escribe la contraseña del Seller Center de Intercorp.' })
    @MaxLength(200)
    password: string;

    @ApiProperty({ description: 'Nombre para distinguir esta cuenta de otras del mismo canal.', required: false, example: 'Intercorp' })
    @IsOptional()
    @IsString()
    @MaxLength(60)
    label?: string;
}
