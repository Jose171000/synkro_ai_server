import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Not, Repository } from 'typeorm';
import { MailService } from '../mail/mail.service';
import { StoreAssignment } from '../stores/entities/store-assignment.entity';
import { StoreMember } from '../stores/entities/store-member.entity';
import { Store } from '../stores/entities/store.entity';
import { permisosEfectivos } from '../stores/permissions';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../users/user-role';
import { StrategyDocument } from './entities/strategy-document.entity';
import { StrategyHillPoint } from './entities/strategy-hill-point.entity';
import { StrategyPost } from './entities/strategy-post.entity';
import { StrategyProject } from './entities/strategy-project.entity';
import { EstrategiaService } from './estrategia.service';
import { armarHilos, ArchivoNoValido, enlaceValido, MAXIMO_DE_ARCHIVOS, MAXIMO_DE_DOCUMENTOS, MAXIMO_DE_MENSAJES, limpiarColina, textoLimpio, tocaAvisar, validarArchivo } from './espacio';
import { SolicitudesService } from './solicitudes.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOLO_CON_PERMISO = 'Tu rol no puede escribir aquí. Pídele al dueño de la tienda que lo habilite.';

const nombreDe = (u?: { name?: string; lastName?: string; email?: string } | null) => (u ? `${u.name ?? ''} ${u.lastName ?? ''}`.trim() || u.email || null : null);

/** El espacio de un proyecto: tablón de mensajes y documentos. Lo ven la agencia y el cliente; escribe la agencia o quien puede enviar solicitudes. */
@Injectable()
export class EspacioService {
    private readonly logger = new Logger(EspacioService.name);
    private readonly avisados = new Map<string, number>();

    constructor(
        @InjectRepository(StrategyPost) private readonly mensajes: Repository<StrategyPost>,
        @InjectRepository(StrategyDocument) private readonly documentos: Repository<StrategyDocument>,
        @InjectRepository(StrategyProject) private readonly proyectos: Repository<StrategyProject>,
        @InjectRepository(Store) private readonly stores: Repository<Store>,
        private readonly estrategia: EstrategiaService,
        @Optional() @InjectRepository(StoreMember) private readonly miembros?: Repository<StoreMember>,
        @Optional() @InjectRepository(StoreAssignment) private readonly asignaciones?: Repository<StoreAssignment>,
        @Optional() @InjectRepository(User) private readonly usuarios?: Repository<User>,
        @Optional() private readonly solicitudes?: SolicitudesService,
        @Optional() private readonly mail?: MailService,
        @Optional() @InjectRepository(StrategyHillPoint) private readonly colina?: Repository<StrategyHillPoint>,
    ) { }

    /** Los correos del cliente (con permiso de ver la estrategia) a quienes llega un mensaje del equipo. */
    private async correosDelCliente(storeId: string, sinUsuarioId: string): Promise<string[]> {
        if (!this.miembros || !this.asignaciones) return [];
        const [miembros, aCargo] = await Promise.all([
            this.miembros.find({ where: { store: { id: storeId } }, relations: { user: true, customRole: true } }),
            this.asignaciones.find({ where: { store: { id: storeId } }, relations: { user: true } }),
        ]);
        const deSynkro = new Set(aCargo.map((a) => a.user.id));
        return [...new Set(miembros
            .filter((x) => x.user.id !== sinUsuarioId && x.user.role !== UserRole.ADMIN && !deSynkro.has(x.user.id) && x.user.isActive !== false && !!x.user.email && permisosEfectivos(x.role, x.customRole).includes('estrategia.ver'))
            .map((x) => x.user.email.trim().toLowerCase()))];
    }

    /**
     * Avisa por correo al otro lado de la conversación: el cliente si escribió el equipo, el equipo si escribió el cliente. Nunca frena
     * ni deshace el mensaje, y no repite el aviso a la misma persona en el mismo proyecto antes de unos minutos.
     */
    private async avisarMensaje(storeId: string, proyecto: StrategyProject, userId: string, side: 'synkro' | 'cliente', titulo: string, cuerpo: string): Promise<void> {
        try {
            if (!this.mail) return;
            const [store, autor] = await Promise.all([
                this.stores.findOne({ where: { id: storeId }, select: { id: true, name: true } }),
                this.usuarios?.findOne({ where: { id: userId }, select: { id: true, name: true, lastName: true, email: true } }),
            ]);
            const correos = side === 'synkro' ? await this.correosDelCliente(storeId, userId) : ((await this.solicitudes?.destinatarios(storeId, autor?.email ?? undefined)) ?? []);
            const quien = nombreDe(autor) || (side === 'synkro' ? 'El equipo de Synkro' : 'El cliente');
            for (const correo of correos) {
                if (!tocaAvisar(this.avisados, `${proyecto.id}:${correo}`)) continue;
                await this.mail.sendAvisoDeEstrategia(correo, {
                    storeName: store?.name ?? 'una tienda',
                    subject: `Nuevo mensaje en «${proyecto.name}»: ${titulo}`,
                    heading: 'Nuevo mensaje',
                    intro: `${quien} escribió en el proyecto «${proyecto.name}». Responde desde Estrategia → Proyectos → Espacio del proyecto.`,
                    title: titulo,
                    lines: [cuerpo.slice(0, 300)],
                    comment: null,
                }).catch((e) => this.logger.error(`No se pudo avisar a ${correo}: ${e?.message}`));
            }
        } catch (e: any) {
            this.logger.error(`No se pudo avisar del mensaje: ${e?.message}`);
        }
    }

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
        const [filas, docs, puntos] = await Promise.all([
            this.mensajes.find({ where: { project: { id: projectId } }, relations: { author: true, parent: true }, order: { createdAt: 'DESC' }, take: MAXIMO_DE_MENSAJES }),
            this.documentos.find({ where: { project: { id: projectId } }, relations: { addedBy: true }, order: { createdAt: 'DESC' }, take: MAXIMO_DE_DOCUMENTOS }),
            this.colina?.find({ where: { project: { id: projectId } }, order: { sort: 'ASC' } }) ?? [],
        ]);
        return {
            mensajes: armarHilos(filas.map((f) => ({ id: f.id, parentId: f.parent?.id ?? null, title: f.title, body: f.body, authorId: f.author?.id ?? null, authorName: nombreDe(f.author), authorSide: f.side, createdAt: f.createdAt })), userId, agencia),
            documentos: docs.map((d) => ({ id: d.id, title: d.title, url: d.url, archivo: d.fileName ? { nombre: d.fileName, tamano: d.size, tipo: d.mimeType } : null, addedByName: nombreDe(d.addedBy), side: d.side, createdAt: d.createdAt, puedeBorrar: agencia || d.addedBy?.id === userId })),
            colina: puntos.map((p) => ({ id: p.id, label: p.label, position: p.position })),
            ultimaActividad: [filas[0]?.createdAt, docs[0]?.createdAt].filter((x): x is Date => !!x).sort((a, b) => b.getTime() - a.getTime())[0] ?? null,
        };
    }

    /** El equipo de Synkro deja los puntos de la colina como quedan en esta lista (se reemplazan los anteriores). */
    async guardarColina(userId: string, storeId: string, projectId: string, puntos: { label?: unknown; position?: unknown }[]) {
        const proyecto = await this.proyecto(storeId, projectId);
        if (!(await this.estrategia.esAgencia(userId, storeId))) throw new ForbiddenException('Solo el equipo de Synkro mueve los puntos de la colina.');
        if (!this.colina) throw new BadRequestException('La colina no está disponible en este momento.');
        const limpios = limpiarColina(puntos);
        await this.colina.delete({ project: { id: projectId } });
        if (limpios.length) await this.colina.save(limpios.map((p, i) => this.colina!.create({ store: { id: storeId } as Store, project: proyecto, label: p.label, position: p.position, sort: i })));
        return { puntos: limpios.length };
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
        void this.avisarMensaje(storeId, proyecto, userId, side, title ?? parent?.title ?? 'Respuesta', body);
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

    /** Sube un archivo (hasta 5 MB) al proyecto. Se guarda aquí, no en un enlace público: solo lo descarga quien ve el proyecto. */
    async subirArchivo(userId: string, storeId: string, projectId: string, archivo: { buffer: Buffer; originalname: string } | undefined, titulo: string | undefined, permisos?: readonly string[]) {
        const proyecto = await this.proyecto(storeId, projectId);
        const side = await this.ladoQueEscribe(userId, storeId, permisos);
        if (!archivo) throw new BadRequestException('Elige un archivo.');
        let valido: { nombre: string; mime: string };
        try {
            valido = validarArchivo(archivo.buffer, archivo.originalname);
        } catch (e) {
            if (e instanceof ArchivoNoValido) throw new BadRequestException(e.message);
            throw e;
        }
        if ((await this.documentos.count({ where: { project: { id: projectId } } })) >= MAXIMO_DE_DOCUMENTOS) throw new BadRequestException(`Un proyecto admite hasta ${MAXIMO_DE_DOCUMENTOS} documentos.`);
        if ((await this.documentos.count({ where: { project: { id: projectId }, mimeType: Not(IsNull()) } })) >= MAXIMO_DE_ARCHIVOS) throw new BadRequestException(`Un proyecto admite hasta ${MAXIMO_DE_ARCHIVOS} archivos. Quita alguno o sube el nuevo a Drive y pega el enlace.`);
        const guardado = await this.documentos.save(this.documentos.create({
            store: { id: storeId } as Store, project: proyecto, addedBy: { id: userId } as User, side,
            title: textoLimpio(titulo, 160) ?? valido.nombre.slice(0, 160), url: null,
            fileName: valido.nombre, mimeType: valido.mime, size: archivo.buffer.length, content: archivo.buffer,
        }));
        return { id: guardado.id };
    }

    /** El archivo, para descargarlo. Quien ve el proyecto puede; se entrega siempre como descarga. */
    async descargar(storeId: string, projectId: string, id: string) {
        await this.proyecto(storeId, projectId);
        const d = UUID.test(id ?? '') ? await this.documentos.createQueryBuilder('d').addSelect('d.content').where('d.id = :id AND d."projectId" = :projectId', { id, projectId }).getOne() : null;
        if (!d?.content || !d.fileName) throw new NotFoundException('Archivo no encontrado.');
        return { nombre: d.fileName, tipo: d.mimeType ?? 'application/octet-stream', contenido: d.content };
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
