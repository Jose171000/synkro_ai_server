import { IsInt, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export class NuevoCheckinDto {
    @IsString()
    @MinLength(5)
    @MaxLength(200)
    question: string;

    /** 1 = lunes … 7 = domingo. */
    @IsInt()
    @Min(1)
    @Max(7)
    weekday: number;
}

export class RespuestaDeCheckinDto {
    @IsString()
    @MinLength(1)
    @MaxLength(1500)
    body: string;
}
