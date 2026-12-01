import { Body, Controller, Delete, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsISO8601, IsInt, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type { Response } from 'express';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RequireSection, SectionAccessGuard } from '../common/guards/section-access.guard';
import { RequirePermission, StoreAccessGuard } from '../stores/store-access.guard';
import { UserRole } from '../users/user-role';
import { GoogleService } from './google.service';
import { ReunionesService } from './reuniones.service';
import { TranscripcionesService } from './transcripciones.service';

export class ReservarDto {
    @IsISO8601()
    start: string;

    @IsString()
    @MaxLength(30)
    reason: string;

    @IsOptional()
    @IsInt()
    minutes?: number;

    @IsOptional()
    @IsUUID()
    withUserId?: string;

    @IsOptional()
    @IsUUID()
    taskId?: string;

    @IsOptional()
    @IsString()
    @MaxLength(300)
    topic?: string;
}

/** Reuniones de la tienda activa. */
@ApiTags('estrategia')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SectionAccessGuard, StoreAccessGuard)
@RequireSection('estrategia')
@Controller('estrategia/reuniones')
export class ReunionesController {
    constructor(private readonly reuniones: ReunionesService, private readonly transcripciones: TranscripcionesService) { }

    @Get()
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Reuniones por venir de la tienda y los motivos que puede elegir' })
    listar(@Req() req) {
        return this.reuniones.listar(req.store.storeId);
    }

    @Get('realizadas')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Reuniones que ya pasaron, con su resumen y puntos importantes' })
    realizadas(@Req() req) {
        return this.transcripciones.realizadas(req.store.storeId);
    }

    @Get(':id/detalle')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Una reunión: resumen, participantes y los acuerdos que salieron de ella' })
    detalle(@Param('id') id: string, @Req() req) {
        return this.transcripciones.detalle(req.user.id, req.store.storeId, id);
    }

    @Get(':id/transcripcion')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'La transcripción completa de una reunión' })
    texto(@Param('id') id: string, @Req() req) {
        return this.transcripciones.texto(req.store.storeId, id);
    }

    @Post(':id/transcripcion')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Busca ahora la transcripción y la resume (solo la agencia)' })
    buscar(@Param('id') id: string, @Req() req) {
        return this.transcripciones.buscarAhora(req.user.id, req.store.storeId, id);
    }

    @Get('horarios')
    @RequirePermission('reuniones.reservar')
    @ApiOperation({ summary: 'Horarios libres del calendario de la agencia (sin decir qué los ocupa)' })
    horarios(@Query('minutos') minutos?: string) {
        return this.reuniones.horarios(new Date(), Number(minutos) || undefined);
    }

    @Post()
    @RequirePermission('reuniones.reservar')
    @ApiOperation({ summary: 'Reserva un horario: crea el evento con Meet y transcripción automática' })
    reservar(@Body() dto: ReservarDto, @Req() req) {
        return this.reuniones.reservar(req.user.id, req.store.storeId, dto.start, dto.reason, { minutos: dto.minutes, conQuien: dto.withUserId, tareaId: dto.taskId, tema: dto.topic });
    }

    @Delete(':id')
    @RequirePermission('reuniones.reservar')
    @ApiOperation({ summary: 'Cancela una reunión (quien la reservó o la agencia)' })
    cancelar(@Param('id') id: string, @Req() req) {
        return this.reuniones.cancelar(req.user.id, req.store.storeId, id);
    }
}

/** Conectar la cuenta de Google de la agencia: solo superadmin. */
@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('admin/google')
export class GoogleAdminController {
    constructor(private readonly google: GoogleService) { }

    @Get()
    @ApiOperation({ summary: 'Si la cuenta de Google está conectada' })
    estado() {
        return this.google.estado();
    }

    @Post('conectar')
    @ApiOperation({ summary: 'Dirección de Google para autorizar la cuenta' })
    conectar(@Req() req) {
        return this.google.urlDeConexion(req.user.id);
    }

    @Delete()
    @ApiOperation({ summary: 'Desconecta la cuenta y revoca el permiso' })
    desconectar() {
        return this.google.desconectar();
    }
}

/** Aquí vuelve Google. Es público: lo protege el `state` de un solo uso que generó un superadmin. */
@Controller('google')
export class GoogleCallbackController {
    constructor(private readonly google: GoogleService) { }

    @Get('callback')
    @ApiExcludeEndpoint()
    async callback(@Query('code') code: string, @Query('state') state: string, @Res() res: Response) {
        const app = (process.env.FRONTEND_URL || 'http://localhost:3000').split(',')[0].trim().replace(/\/+$/, '');
        try {
            await this.google.conectar(code, state);
            return res.redirect(`${app}/?google=conectado`);
        } catch {
            return res.redirect(`${app}/?google=error`);
        }
    }
}
