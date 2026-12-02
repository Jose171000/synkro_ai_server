import { Body, Controller, Delete, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RequireSection, SectionAccessGuard } from '../common/guards/section-access.guard';
import { RequirePermission, StoreAccessGuard } from '../stores/store-access.guard';
import { CheckinsService } from './checkins.service';
import { NuevoCheckinDto, RespuestaDeCheckinDto } from './dto/checkins.dto';

/** Check-ins semanales de los proyectos de la tienda activa. Preparar es de la agencia; contestar, de quien puede enviar solicitudes. */
@ApiTags('estrategia')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SectionAccessGuard, StoreAccessGuard)
@RequireSection('estrategia')
@Controller('estrategia/checkins')
export class CheckinsController {
    constructor(private readonly checkins: CheckinsService) { }

    @Get(':projectId')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Los check-ins de un proyecto con las respuestas de esta ronda y la anterior' })
    ver(@Param('projectId') projectId: string, @Req() req) {
        return this.checkins.ver(req.user.id, req.store.storeId, projectId);
    }

    @Post(':projectId')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Prepara un check-in semanal (solo la agencia)' })
    crear(@Param('projectId') projectId: string, @Body() dto: NuevoCheckinDto, @Req() req) {
        return this.checkins.crear(req.user.id, req.store.storeId, projectId, dto);
    }

    @Delete(':projectId/:id')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Quita un check-in (solo la agencia)' })
    borrar(@Param('projectId') projectId: string, @Param('id') id: string, @Req() req) {
        return this.checkins.borrar(req.user.id, req.store.storeId, projectId, id);
    }

    @Post(':projectId/:id/respuesta')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Contesta la ronda de hoy (la agencia, o el cliente con permiso de enviar solicitudes)' })
    responder(@Param('projectId') projectId: string, @Param('id') id: string, @Body() dto: RespuestaDeCheckinDto, @Req() req) {
        return this.checkins.responder(req.user.id, req.store.storeId, projectId, id, dto.body, req.store.permissions);
    }
}
