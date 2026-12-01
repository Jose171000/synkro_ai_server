import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RequireSection, SectionAccessGuard } from '../common/guards/section-access.guard';
import { RequirePermission, StoreAccessGuard } from '../stores/store-access.guard';
import { ActualizarProyectoDto, CrearProyectoDto, DecidirPropuestaDto, EntenderObjetivoDto, ObjetivoDto } from './dto/plan.dto';
import { PlanService } from './plan.service';

/** Objetivo y proyectos de la tienda activa. Escribir exige además ser de la agencia (se comprueba en el servicio). */
@ApiTags('estrategia')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SectionAccessGuard, StoreAccessGuard)
@RequireSection('estrategia')
@Controller('estrategia/plan')
export class PlanController {
    constructor(private readonly planes: PlanService) { }

    @Get()
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Objetivo con sus resultados clave y proyectos con su avance' })
    plan(@Req() req, @Query('comoCliente') comoCliente?: string) {
        return this.planes.plan(req.user.id, req.store.storeId, comoCliente === '1');
    }

    @Put('objetivo')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Crea o cambia el objetivo de la tienda (solo la agencia)' })
    objetivo(@Body() dto: ObjetivoDto, @Req() req) {
        return this.planes.guardarObjetivo(req.user.id, req.store.storeId, dto);
    }

    // Escribir el objetivo lo puede el cliente con permiso de aprobar (queda como propuesta) y la agencia (queda en vigor).
    @Post('objetivo/entender')
    @RequirePermission('estrategia.aprobar')
    @ApiOperation({ summary: 'La IA entiende el objetivo escrito con palabras y propone metas medibles; no guarda nada' })
    entender(@Body() dto: EntenderObjetivoDto, @Req() req) {
        return this.planes.entenderObjetivo(req.user.id, req.store.storeId, dto.texto);
    }

    @Post('objetivo/proponer')
    @RequirePermission('estrategia.aprobar')
    @ApiOperation({ summary: 'Guarda el objetivo: la agencia lo deja en vigor; el cliente lo deja como propuesta por aprobar' })
    proponer(@Body() dto: ObjetivoDto, @Req() req) {
        return this.planes.proponerObjetivo(req.user.id, req.store.storeId, dto);
    }

    @Post('objetivo/propuesta/aprobar')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'La agencia aprueba la propuesta del cliente' })
    aprobarPropuesta(@Req() req) {
        return this.planes.decidirPropuesta(req.user.id, req.store.storeId, true);
    }

    @Post('objetivo/propuesta/rechazar')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'La agencia devuelve la propuesta del cliente con lo que hay que cambiar' })
    rechazarPropuesta(@Body() dto: DecidirPropuestaDto, @Req() req) {
        return this.planes.decidirPropuesta(req.user.id, req.store.storeId, false, dto.comentario);
    }

    @Post('proyectos')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Crea un proyecto (solo la agencia)' })
    crear(@Body() dto: CrearProyectoDto, @Req() req) {
        return this.planes.crearProyecto(req.user.id, req.store.storeId, dto);
    }

    @Patch('proyectos/:id')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Cambia un proyecto (solo la agencia)' })
    actualizar(@Param('id') id: string, @Body() dto: ActualizarProyectoDto, @Req() req) {
        return this.planes.actualizarProyecto(req.user.id, req.store.storeId, id, dto);
    }

    @Delete('proyectos/:id')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Elimina un proyecto; sus pendientes quedan sueltos (solo la agencia)' })
    eliminar(@Param('id') id: string, @Req() req) {
        return this.planes.eliminarProyecto(req.user.id, req.store.storeId, id);
    }
}
