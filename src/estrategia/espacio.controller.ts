import { Body, Controller, Delete, Get, Param, Post, Put, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RequireSection, SectionAccessGuard } from '../common/guards/section-access.guard';
import { RequirePermission, StoreAccessGuard } from '../stores/store-access.guard';
import { ColinaDto, NuevoDocumentoDto, NuevoMensajeDto } from './dto/espacio.dto';
import { MAXIMO_DE_ARCHIVO } from './espacio';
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

    @Put(':projectId/colina')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Deja los puntos del gráfico de colina del proyecto (solo la agencia)' })
    guardarColina(@Param('projectId') projectId: string, @Body() dto: ColinaDto, @Req() req) {
        return this.espacio.guardarColina(req.user.id, req.store.storeId, projectId, dto.puntos);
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

    @Post(':projectId/documentos/archivo')
    @RequirePermission('estrategia.ver')
    @UseInterceptors(FileInterceptor('archivo', { limits: { fileSize: MAXIMO_DE_ARCHIVO + 1, files: 1 } }))
    @ApiOperation({ summary: 'Sube un archivo al proyecto (PDF, Word, Excel, PowerPoint, imagen, CSV o texto; hasta 5 MB)' })
    subirArchivo(@Param('projectId') projectId: string, @UploadedFile() archivo: Express.Multer.File | undefined, @Body('title') title: string | undefined, @Req() req) {
        return this.espacio.subirArchivo(req.user.id, req.store.storeId, projectId, archivo, title, req.store.permissions);
    }

    @Get(':projectId/documentos/:id/archivo')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Descarga un archivo del proyecto' })
    async descargar(@Param('projectId') projectId: string, @Param('id') id: string, @Req() req, @Res() res: Response) {
        const a = await this.espacio.descargar(req.store.storeId, projectId, id);
        // Siempre como descarga y con el tipo que se validó al subirlo: nada se abre dentro de la página.
        res.setHeader('Content-Type', a.tipo);
        res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(a.nombre)}`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Length', String(a.contenido.length));
        res.end(a.contenido);
    }

    @Delete(':projectId/documentos/:id')
    @RequirePermission('estrategia.ver')
    @ApiOperation({ summary: 'Quita un documento (quien lo agregó o la agencia)' })
    borrarDocumento(@Param('projectId') projectId: string, @Param('id') id: string, @Req() req) {
        return this.espacio.borrarDocumento(req.user.id, req.store.storeId, projectId, id);
    }
}
