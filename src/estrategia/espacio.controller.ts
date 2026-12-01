import { Body, Controller, Delete, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RequireSection, SectionAccessGuard } from '../common/guards/section-access.guard';
import { RequirePermission, StoreAccessGuard } from '../stores/store-access.guard';
import { NuevoDocumentoDto, NuevoMensajeDto } from './dto/espacio.dto';
import { EspacioService } from './espacio.service';

/** El espacio de un proyecto de la tienda activa: tablón de mensajes y documentos. Escribir exige poder enviar solicitudes (o ser de la agencia). */
@ApiTags('estrategia')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SectionAccessGuard, StoreAccessGuard)
@RequireSection('estrategia')
@Controller('estrategia/espacio')
export class EspacioController {
    constructor(private readonly espacio: EspacioService) { }

    @Get(':projectId')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Mensajes y documentos de un proyecto' })
    ver(@Param('projectId') projectId: string, @Req() req) {
        return this.espacio.ver(req.user.id, req.store.storeId, projectId);
    }

    @Post(':projectId/mensajes')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Escribe un mensaje en el tablón o responde a uno (agencia o cliente con permiso de enviar solicitudes)' })
    escribir(@Param('projectId') projectId: string, @Body() dto: NuevoMensajeDto, @Req() req) {
        return this.espacio.escribir(req.user.id, req.store.storeId, projectId, dto, req.store.permissions);
    }

    @Delete(':projectId/mensajes/:id')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Borra un mensaje (quien lo escribió o la agencia)' })
    borrarMensaje(@Param('projectId') projectId: string, @Param('id') id: string, @Req() req) {
        return this.espacio.borrarMensaje(req.user.id, req.store.storeId, projectId, id);
    }

    @Post(':projectId/documentos')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Agrega un documento (enlace) al proyecto (agencia o cliente con permiso de enviar solicitudes)' })
    agregarDocumento(@Param('projectId') projectId: string, @Body() dto: NuevoDocumentoDto, @Req() req) {
        return this.espacio.agregarDocumento(req.user.id, req.store.storeId, projectId, dto, req.store.permissions);
    }

    @Delete(':projectId/documentos/:id')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Quita un documento (quien lo agregó o la agencia)' })
    borrarDocumento(@Param('projectId') projectId: string, @Param('id') id: string, @Req() req) {
        return this.espacio.borrarDocumento(req.user.id, req.store.storeId, projectId, id);
    }
}
