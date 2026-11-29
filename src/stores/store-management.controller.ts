import { Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { UserRole } from '../users/user-role';
import { AsignarResponsableDto, CambiarGestionDto, GestionEnLoteDto } from './dto/gestion.dto';
import { StoreManagementService } from './store-management.service';

/** Qué gestiona la agencia: solo superadmin. */
@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('admin/gestion')
export class StoreManagementController {
    constructor(private readonly gestion: StoreManagementService) { }

    @Get('tiendas')
    @ApiOperation({ summary: 'Todas las tiendas, gestionadas o no, con su cuenta y sus responsables' })
    listar() {
        return this.gestion.listar();
    }

    @Post('lote')
    @ApiOperation({ summary: 'Cambia la gestión y/o asigna un responsable a varias tiendas a la vez' })
    enLote(@Body() dto: GestionEnLoteDto, @Req() req) {
        return this.gestion.enLote(req.user.id, dto);
    }

    @Patch('tiendas/:storeId')
    @ApiOperation({ summary: 'Pasa una tienda a gestión o la devuelve a solo sincronización' })
    cambiar(@Param('storeId') storeId: string, @Body() dto: CambiarGestionDto, @Req() req) {
        return this.gestion.cambiarGestion(req.user.id, storeId, dto.managed);
    }

    @Post('tiendas/:storeId/responsables')
    @ApiOperation({ summary: 'Asigna un responsable a una tienda gestionada (o cambia su área o lo hace principal)' })
    asignar(@Param('storeId') storeId: string, @Body() dto: AsignarResponsableDto, @Req() req) {
        return this.gestion.asignar(req.user.id, storeId, dto.userId, dto.area, dto.principal);
    }

    @Delete('tiendas/:storeId/responsables/:userId')
    @ApiOperation({ summary: 'Quita a un responsable de la tienda' })
    quitar(@Param('storeId') storeId: string, @Param('userId') userId: string, @Req() req) {
        return this.gestion.quitar(req.user.id, storeId, userId);
    }

    @Post('cuentas/:ownerId/responsables')
    @ApiOperation({ summary: 'Asigna a alguien a todas las tiendas gestionadas de una cuenta' })
    asignarACuenta(@Param('ownerId') ownerId: string, @Body() dto: AsignarResponsableDto, @Req() req) {
        return this.gestion.asignarATodaLaCuenta(req.user.id, ownerId, dto.userId, dto.area);
    }
}
