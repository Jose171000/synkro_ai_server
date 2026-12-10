import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class CheckResetTokenDto {
    @ApiProperty({ description: 'Token del enlace de recuperación' })
    @IsString()
    @IsNotEmpty()
    token: string;
}
