import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Store } from '../stores/entities/store.entity';
import { User } from '../users/entities/user.entity';
import { StrategyDocument } from './entities/strategy-document.entity';
import { StrategyPost } from './entities/strategy-post.entity';
import { StrategyProject } from './entities/strategy-project.entity';
import { EstrategiaService } from './estrategia.service';
import { armarHilos, enlaceValido, MAXIMO_DE_DOCUMENTOS, MAXIMO_DE_MENSAJES, textoLimpio } from './espacio';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOLO_CON_PERMISO = 'Tu rol no puede escribir aquí. Pídele al dueño de la tienda que lo habilite.';

const nombreDe = (u?: { name?: string; lastName?: string; email?: string } | null) => (u ? `${u.name ?? ''} ${u.lastName ?? ''}`.trim() || u.email || null : null);

/** El espacio de un proyecto: tablón de mensajes y documentos. Lo ven la agencia y el cliente; escribe la agencia o quien puede enviar solicitudes. */
@Injectable()
export class EspacioService {
    constructor(
        @InjectRepository(StrategyPost) private readonly mensajes: Repository<StrategyPost>,
        @InjectRepository(StrategyDocument) private readonly documentos: Repository<StrategyDocument>,
        @InjectRepository(StrategyProject) private readonly proyectos: Repository<StrategyProject>,
        @InjectRepository(Store) private readonly stores: Repository<Store>,
        private readonly estrategia: EstrategiaService,
    ) { }

    /** El proyecto tiene que ser de esta tienda, y la tienda estar gestionada. */
    private async proyecto(storeId: string, projectId: string): Promise<StrategyProject> {
        await this.estrategia.exigirGestionada(storeId);
        const p = UUID.test(projectId ?? '') ? await this.proyectos.findOne({ where: { id: projectId, store: { id: storeId } } }) : null;
        if (!p) throw new NotFoundException('Proyecto no encontrado.');
        return p;
    }

    /** De qué lado escribe: la agencia, o el cliente con permiso de enviar solicitudes. */
    private async ladoQueEscribe(userId: string, storeId: string, permisos?: readonly string[]): Promise<'synkro' | 'cliente'> {
        if (await this.estrategia.esAgencia(userId, storeId)) return 'synkro';
        if (!permisos?.includes('solicitudes.crear')) throw new ForbiddenException(SOLO_CON_PERMISO);
        return 'cliente';
    }

    async ver(userId: string, storeId: string, projectId: string) {
        await this.proyecto(storeId, projectId);
        const agencia = await this.estrategia.esAgencia(userId, storeId);
        const [filas, docs] = await Promise.all([
            this.mensajes.find({ where: { project: { id: projectId } }, relations: { author: true, parent: true }, order: { createdAt: 'DESC' }, take: MAXIMO_DE_MENSAJES }),
            this.documentos.find({ where: { project: { id: projectId } }, relations: { addedBy: true }, order: { createdAt: 'DESC' }, take: MAXIMO_DE_DOCUMENTOS }),
        ]);
        return {
            mensajes: armarHilos(filas.map((f) => ({ id: f.id, parentId: f.parent?.id ?? null, title: f.title, body: f.body, authorId: f.author?.id ?? null, authorName: nombreDe(f.author), authorSide: f.side, createdAt: f.createdAt })), userId, agencia),
            documentos: docs.map((d) => ({ id: d.id, title: d.title, url: d.url, addedByName: nombreDe(d.addedBy), side: d.side, createdAt: d.createdAt, puedeBorrar: agencia || d.addedBy?.id === userId })),
            ultimaActividad: [filas[0]?.createdAt, docs[0]?.createdAt].filter((x): x is Date => !!x).sort((a, b) => b.getTime() - a.getTime())[0] ?? null,
        };
    }

    async escribir(userId: string, storeId: string, projectId: string, dto: { title?: string; body: string; parentId?: string }, permisos?: readonly string[]) {
        const proyecto = await this.proyecto(storeId, projectId);
        const side = await this.ladoQueEscribe(userId, storeId, permisos);
        const body = textoLimpio(dto.body, 4000);
        if (!body) throw new BadRequestException('Escribe el mensaje.');
        let parent: StrategyPost | null = null;
        if (dto.parentId) {
            parent = UUID.test(dto.parentId) ? await this.mensajes.findOne({ where: { id: dto.parentId, project: { id: projectId } }, relations: { parent: true } }) : null;
            if (!parent) throw new BadRequestException('Ese mensaje no está en este proyecto.');
            // Las respuestas van al mensaje inicial: no hay respuestas de respuestas.
            if (parent.parent) throw new BadRequestException('Responde al mensaje inicial.');
        }
        const title = parent ? null : textoLimpio(dto.title, 160);
        if (!parent && !title) throw new BadRequestException('Ponle un título al mensaje.');
        const guardado = await this.mensajes.save(this.mensajes.create({ store: { id: storeId } as Store, project: proyecto, parent, author: { id: userId } as User, side, title, body }));
        return { id: guardado.id };
    }

    async borrarMensaje(userId: string, storeId: string, projectId: string, id: string) {
        await this.proyecto(storeId, projectId);
        const m = UUID.test(id ?? '') ? await this.mensajes.findOne({ where: { id, project: { id: projectId } }, relations: { author: true } }) : null;
        if (!m) throw new NotFoundException('Mensaje no encontrado.');
        if (m.author?.id !== userId && !(await this.estrategia.esAgencia(userId, storeId))) throw new ForbiddenException('Solo quien lo escribió o el equipo de Synkro puede borrarlo.');
        await this.mensajes.delete({ id: m.id });
        return { deleted: true };
    }

    async agregarDocumento(userId: string, storeId: string, projectId: string, dto: { title: string; url: string }, permisos?: readonly string[]) {
        const proyecto = await this.proyecto(storeId, projectId);
        const side = await this.ladoQueEscribe(userId, storeId, permisos);
        const url = enlaceValido(dto.url);
        if (!url) throw new BadRequestException('Pega un enlace que empiece con https://');
        const title = textoLimpio(dto.title, 160);
        if (!title) throw new BadRequestException('Ponle un nombre al documento.');
        if ((await this.documentos.count({ where: { project: { id: projectId } } })) >= MAXIMO_DE_DOCUMENTOS) throw new BadRequestException(`Un proyecto admite hasta ${MAXIMO_DE_DOCUMENTOS} documentos.`);
        const guardado = await this.documentos.save(this.documentos.create({ store: { id: storeId } as Store, project: proyecto, addedBy: { id: userId } as User, side, title, url }));
        return { id: guardado.id };
    }

    async borrarDocumento(userId: string, storeId: string, projectId: string, id: string) {
        await this.proyecto(storeId, projectId);
        const d = UUID.test(id ?? '') ? await this.documentos.findOne({ where: { id, project: { id: projectId } }, relations: { addedBy: true } }) : null;
        if (!d) throw new NotFoundException('Documento no encontrado.');
        if (d.addedBy?.id !== userId && !(await this.estrategia.esAgencia(userId, storeId))) throw new ForbiddenException('Solo quien lo agregó o el equipo de Synkro puede quitarlo.');
        await this.documentos.delete({ id: d.id });
        return { deleted: true };
    }
}
