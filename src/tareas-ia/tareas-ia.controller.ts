import { Body, Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RequireSection, SectionAccessGuard } from '../common/guards/section-access.guard';
import { RequirePermission, StoreAccessGuard } from '../stores/store-access.guard';
import { TareasIaService } from './tareas-ia.service';

export class PrepararTareaDto {
    @ApiProperty({ example: 'Baja 10% a las sandalias de verano hasta el 15 de noviembre' })
    @IsString()
    @MinLength(5)
    @MaxLength(1000)
    instruccion: string;
}

/**
 * Tareas de la IA sobre los productos. Preparar solo propone (no cambia nada); aplicar y deshacer exigen, además del permiso de
 * la ruta, poder aprobar cambios y el permiso de lo que toca (se comprueba en el servicio).
 */
@ApiTags('estrategia')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SectionAccessGuard, StoreAccessGuard)
@RequireSection('estrategia')
@Controller('estrategia/tareas-ia')
export class TareasIaController {
    constructor(private readonly tareas: TareasIaService) { }

    @Get()
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Las últimas tareas de la IA de la tienda: propuestas, aplicadas y deshechas' })
    listar(@Req() req) {
        return this.tareas.listar(req.store.storeId);
    }

    @Post('preparar')
    @RequirePermission('solicitudes.crear')
    @ApiOperation({ summary: 'La IA entiende el pedido y arma la vista previa; no cambia nada' })
    preparar(@Body() dto: PrepararTareaDto, @Req() req) {
        return this.tareas.preparar(req.user.id, req.store.storeId, dto.instruccion);
    }

    @Post(':id/aplicar')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Aprueba y aplica la tarea (exige poder aprobar cambios y el permiso de lo que toca)' })
    aplicar(@Param('id') id: string, @Req() req) {
        return this.tareas.aplicar(req.user.id, req.store.storeId, id, req.store.permissions);
    }

    @Post(':id/pedir-aprobacion')
    @RequirePermission('solicitudes.crear')
    @ApiOperation({ summary: 'Deja la tarea esperando a alguien que pueda aprobarla y le avisa por correo' })
    pedirAprobacion(@Param('id') id: string, @Req() req) {
        return this.tareas.pedirAprobacion(req.user.id, req.store.storeId, id);
    }

    @Post(':id/descartar')
    @RequirePermission('solicitudes.crear')
    @ApiOperation({ summary: 'Descarta una propuesta (quien la pidió o quien puede aprobar cambios)' })
    descartar(@Param('id') id: string, @Req() req) {
        return this.tareas.descartar(req.user.id, req.store.storeId, id, req.store.permissions);
    }

    @Post(':id/deshacer')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Deshace lo que se pudo de una tarea aplicada (exige los mismos permisos que aplicar)' })
    deshacer(@Param('id') id: string, @Req() req) {
        return this.tareas.deshacer(req.user.id, req.store.storeId, id, req.store.permissions);
    }
}
