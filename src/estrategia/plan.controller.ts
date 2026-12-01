import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RequireSection, SectionAccessGuard } from '../common/guards/section-access.guard';
import { RequirePermission, StoreAccessGuard } from '../stores/store-access.guard';
import { ActualizarProyectoDto, CrearProyectoDto, ObjetivoDto } from './dto/plan.dto';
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
