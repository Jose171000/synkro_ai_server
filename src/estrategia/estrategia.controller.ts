import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RequireSection, SectionAccessGuard } from '../common/guards/section-access.guard';
import { RequirePermission, StoreAccessGuard } from '../stores/store-access.guard';
import { ActualizarTareaDto, CrearTareaDto, RevisarTareaDto } from './dto/tarea.dto';
import { EstrategiaService } from './estrategia.service';
import { PortafolioService } from './portafolio.service';

/** Pendientes de la tienda activa. Escribir exige además ser de la agencia (se comprueba en el servicio). */
@ApiTags('estrategia')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SectionAccessGuard, StoreAccessGuard)
@RequireSection('estrategia')
@Controller('estrategia/tareas')
export class EstrategiaController {
    constructor(private readonly estrategia: EstrategiaService) { }

    @Get()
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Pendientes de la tienda (el cliente solo ve los marcados como visibles, sin notas internas)' })
    tablero(@Req() req, @Query('comoCliente') comoCliente?: string) {
        return this.estrategia.tablero(req.user.id, req.store.storeId, comoCliente === '1');
    }

    @Post()
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Crea un pendiente (la agencia, o el cliente con permiso de enviar solicitudes: una tarea para su equipo o para Synkro)' })
    crear(@Body() dto: CrearTareaDto, @Req() req) {
        return this.estrategia.crear(req.user.id, req.store.storeId, dto, req.store.permissions);
    }

    @Patch(':id')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Cambia o mueve un pendiente (la agencia; el cliente, lo que creó o lo que le toca a su lado)' })
    actualizar(@Param('id') id: string, @Body() dto: ActualizarTareaDto, @Req() req) {
        return this.estrategia.actualizar(req.user.id, req.store.storeId, id, dto, req.store.permissions);
    }

    @Delete(':id')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Elimina un pendiente (la agencia; el cliente, lo que creó)' })
    eliminar(@Param('id') id: string, @Req() req) {
        return this.estrategia.eliminar(req.user.id, req.store.storeId, id, req.store.permissions);
    }

    @Post(':id/revision')
    @RequirePermission('estrategia.aprobar')
    @ApiOperation({ summary: 'Aprueba una entrega o pide cambios' })
    revisar(@Param('id') id: string, @Body() dto: RevisarTareaDto, @Req() req) {
        return this.estrategia.revisar(req.user.id, req.store.storeId, id, dto.aprobar, dto.comentario);
    }
}

/** El portafolio cruza varias tiendas: no depende de la tienda activa. */
@ApiTags('estrategia')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SectionAccessGuard)
@RequireSection('estrategia')
@Controller('estrategia/portafolio')
export class PortafolioController {
    constructor(private readonly estrategia: EstrategiaService, private readonly cartera: PortafolioService) { }

    @Get('resumen')
    @ApiOperation({ summary: 'Cuentas con sus tiendas, cifras y carga por responsable (el superadmin ve también las de solo sincronización)' })
    resumen(@Req() req) {
        return this.cartera.resumen(req.user.id);
    }

    @Get()
    @ApiOperation({ summary: 'Tiendas gestionadas de quien pregunta (todas para el superadmin), con su avance; vacío para un cliente' })
    portafolio(@Req() req) {
        return this.estrategia.portafolio(req.user.id);
    }
}
