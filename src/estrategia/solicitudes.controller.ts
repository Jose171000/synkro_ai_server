import { Body, Controller, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RequireSection, SectionAccessGuard } from '../common/guards/section-access.guard';
import { RequirePermission, StoreAccessGuard } from '../stores/store-access.guard';
import { UserRole } from '../users/user-role';
import { ChatDeSolicitudDto, ConvertirSolicitudDto, CrearSolicitudDto, ResponderSolicitudDto } from './dto/solicitud.dto';
import { SolicitudesService } from './solicitudes.service';

/** Solicitudes de la tienda activa, gestionada o de solo sincronización. */
@ApiTags('estrategia')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SectionAccessGuard, StoreAccessGuard)
@RequireSection('estrategia')
@Controller('estrategia/solicitudes')
export class SolicitudesController {
    constructor(private readonly solicitudes: SolicitudesService) { }

    @Get()
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Solicitudes de la tienda y los tipos que puede pedir' })
    listar(@Req() req) {
        return this.solicitudes.listar(req.store.storeId);
    }

    @Post(':id/convertir')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Pasa el pendiente de una solicitud a un proyecto (solo la agencia)' })
    convertir(@Param('id') id: string, @Body() dto: ConvertirSolicitudDto, @Req() req) {
        return this.solicitudes.convertir(req.user.id, req.store.storeId, id, dto.projectId);
    }

    @Post('chat')
    @RequirePermission('solicitudes.crear')
    @ApiOperation({ summary: 'Un turno del chat con IA: detecta el tipo y llena los campos de la solicitud; no la envía' })
    chat(@Body() dto: ChatDeSolicitudDto, @Req() req) {
        return this.solicitudes.chat(req.user.id, req.store.storeId, dto);
    }

    @Post()
    @RequirePermission('solicitudes.crear')
    @ApiOperation({ summary: 'Envía una solicitud al equipo (avisa por correo)' })
    crear(@Body() dto: CrearSolicitudDto, @Req() req) {
        return this.solicitudes.crear(req.user.id, req.store.storeId, dto);
    }
}

/** La bandeja de la agencia: solo superadmin. */
@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('admin/solicitudes')
export class BandejaDeSolicitudesController {
    constructor(private readonly solicitudes: SolicitudesService) { }

    @Get()
    @ApiOperation({ summary: 'Solicitudes abiertas de todas las tiendas' })
    bandeja() {
        return this.solicitudes.bandeja();
    }

    @Patch(':id')
    @ApiOperation({ summary: 'Cambia el estado o contesta una solicitud (al terminarla avisa a quien la pidió)' })
    responder(@Param('id') id: string, @Body() dto: ResponderSolicitudDto) {
        return this.solicitudes.responder(id, dto);
    }
}
