import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Store } from '../stores/entities/store.entity';
import { User } from '../users/entities/user.entity';
import { ActualizarProyectoDto, CrearProyectoDto, ObjetivoDto } from './dto/plan.dto';
import { MailService } from '../mail/mail.service';
import { Logger, Optional } from '@nestjs/common';
import { PropuestaDeObjetivo, ResultadoClave, StrategyObjective } from './entities/strategy-objective.entity';
import { ObjetivoIa } from './objetivo-ia';
import { ResultadosEnVivo } from './resultados-en-vivo';
import { SolicitudesService } from './solicitudes.service';
import { StrategyProject } from './entities/strategy-project.entity';
import { StrategyTask } from './entities/strategy-task.entity';
import { estaVencida, EstrategiaService, hoyEnLima } from './estrategia.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIA = 24 * 3600 * 1000;

export const avanceDeResultado = (r: Pick<ResultadoClave, 'current' | 'target'>) => (r.target > 0 ? Math.round(Math.min(r.current / r.target, 1) * 100) : 0);

/** El avance del objetivo es el promedio de sus resultados clave; sin resultados, no hay número. */
export const avanceDeObjetivo = (results: readonly Pick<ResultadoClave, 'current' | 'target'>[]) =>
    (results.length ? Math.round(results.reduce((t, r) => t + avanceDeResultado(r), 0) / results.length) : null);

/**
 * En riesgo: tiene algún pendiente vencido, o su avance va por detrás de lo que tocaría a estas alturas según sus fechas.
 * Sin fechas de inicio y fin no se compara.
 */
export function proyectoEnRiesgo(p: { startDate: string | null; endDate: string | null }, avance: number | null, hayVencidos: boolean, hoy = hoyEnLima()): boolean {
    if (hayVencidos) return true;
    if (!p.startDate || !p.endDate || avance === null || avance >= 100) return false;
    const inicio = Date.parse(p.startDate), fin = Date.parse(p.endDate), ahora = Date.parse(hoy);
    if (ahora > fin) return true;
    const duracion = Math.max(fin - inicio, DIA);
    const esperado = Math.max(0, Math.min(1, (ahora - inicio) / duracion)) * 100;
    return avance < esperado;
}

/** El plan de una tienda gestionada: su objetivo y sus proyectos. Lo escribe la agencia; el cliente lo mira. */
@Injectable()
export class PlanService {
    constructor(
        @InjectRepository(StrategyObjective) private readonly objetivos: Repository<StrategyObjective>,
        @InjectRepository(StrategyProject) private readonly proyectos: Repository<StrategyProject>,
        @InjectRepository(StrategyTask) private readonly tareas: Repository<StrategyTask>,
        private readonly estrategia: EstrategiaService,
        // Opcionales para no romper quien arma el servicio a mano (pruebas): sin ellos no hay resultados en vivo ni IA.
        @Optional() private readonly vivo?: ResultadosEnVivo,
        @Optional() private readonly ia?: ObjetivoIa,
        @Optional() private readonly solicitudes?: SolicitudesService,
        @Optional() private readonly mail?: MailService,
        @Optional() @InjectRepository(User) private readonly users?: Repository<User>,
    ) { }

    private readonly logger = new Logger(PlanService.name);

    private resultados(storeId: string, results: readonly ResultadoClave[], dueDate: string | null) {
        return this.vivo ? this.vivo.conValores(storeId, results, dueDate) : Promise.resolve(results.map((r) => ({ ...r, automatico: false })));
    }

    async plan(userId: string, storeId: string, comoCliente = false) {
        await this.estrategia.exigirGestionada(storeId);
        const agencia = !comoCliente && (await this.estrategia.esAgencia(userId, storeId));
        const [fila, proyectos, tareas] = await Promise.all([
            this.objetivos.findOne({ where: { store: { id: storeId } } }),
            this.proyectos.find({ where: { store: { id: storeId } }, relations: { owner: true }, order: { createdAt: 'ASC' } }),
            // El cliente solo cuenta lo que ve: las cifras no revelan que hay pendientes ocultos.
            this.tareas.find({ where: { store: { id: storeId }, ...(agencia ? {} : { visibleToClient: true }) }, relations: { project: true } }),
        ]);
        // Sin título no hay objetivo en curso: solo una propuesta del cliente que espera su aprobación.
        const objetivo = fila?.title ? fila : null;
        const [enVivo, propuestaEnVivo] = await Promise.all([
            objetivo ? this.resultados(storeId, objetivo.results, objetivo.dueDate) : Promise.resolve([]),
            fila?.proposal ? this.resultados(storeId, fila.proposal.results, fila.proposal.dueDate) : Promise.resolve([]),
        ]);
        return {
            agencia,
            propuesta: fila?.proposal
                ? {
                    title: fila.proposal.title,
                    dueDate: fila.proposal.dueDate,
                    status: fila.proposal.status,
                    comment: fila.proposal.comment,
                    proposedByName: fila.proposal.proposedByName,
                    proposedAt: fila.proposal.proposedAt,
                    results: propuestaEnVivo.map((r) => ({ ...r, avance: avanceDeResultado(r) })),
                }
                : null,
            objetivo: objetivo
                ? {
                    title: objetivo.title,
                    dueDate: objetivo.dueDate,
                    avance: avanceDeObjetivo(enVivo),
                    results: enVivo.map((r) => ({ ...r, avance: avanceDeResultado(r) })),
                }
                : null,
            proyectos: proyectos.map((p) => {
                const suyas = tareas.filter((t) => t.project?.id === p.id);
                const listas = suyas.filter((t) => t.status === 'listo').length;
                const avance = suyas.length ? Math.round((listas / suyas.length) * 100) : null;
                return {
                    id: p.id,
                    name: p.name,
                    ownerId: p.owner?.id ?? null,
                    ownerName: p.owner ? `${p.owner.name ?? ''} ${p.owner.lastName ?? ''}`.trim() : null,
                    startDate: p.startDate,
                    endDate: p.endDate,
                    total: suyas.length,
                    listas,
                    avance,
                    enRiesgo: proyectoEnRiesgo(p, avance, suyas.some((t) => estaVencida(t))),
                };
            }),
        };
    }

    async guardarObjetivo(userId: string, storeId: string, dto: ObjetivoDto) {
        await this.estrategia.exigirAgencia(userId, storeId);
        const title = dto.title.trim();
        if (title.length < 3) throw new BadRequestException('Escribe el objetivo.');
        const actual = await this.objetivos.findOne({ where: { store: { id: storeId } } });
        const objetivo = actual ?? this.objetivos.create({ store: { id: storeId } as Store });
        objetivo.title = title;
        objetivo.dueDate = dto.dueDate ?? null;
        objetivo.results = this.limpiarResultados(dto.results);
        await this.objetivos.save(objetivo);
        return this.plan(userId, storeId);
    }

    /** Los resultados tal como se guardan: lo que se mide solo no lleva un «vamos en» escrito (se calcula cada vez). */
    private limpiarResultados(resultados: ObjetivoDto['results']): ResultadoClave[] {
        return resultados.map((r) => ({
            title: r.title.trim(),
            current: r.fuente ? 0 : r.current,
            target: r.target,
            ...(r.unit?.trim() ? { unit: r.unit.trim() } : {}),
            ...(r.fuente
                ? { fuente: { tipo: r.fuente.tipo, ...(r.fuente.tipo === 'canales' ? {} : { canales: [...new Set((r.fuente.canales ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean))] }), ...(r.fuente.desde ? { desde: r.fuente.desde } : {}) } }
                : {}),
        }));
    }

    /** La IA entiende lo que la persona escribió y propone metas medibles, con lo que llevan hoy. No guarda nada. */
    async entenderObjetivo(userId: string, storeId: string, escrito: string) {
        await this.estrategia.exigirGestionada(storeId);
        if (!this.ia || !this.vivo) throw new BadRequestException('La IA no está disponible en este momento.');
        const texto = (escrito ?? '').trim();
        if (texto.length < 5) throw new BadRequestException('Cuéntanos el objetivo con tus palabras.');
        const canales = await this.vivo.canalesDeTienda(storeId);
        let entendido;
        try {
            entendido = await this.ia.entender(texto, { userId, canales });
        } catch (e: any) {
            this.logger.error(`La IA no pudo entender el objetivo de ${storeId}: ${e?.message}`);
            throw new BadRequestException('No pude entender el objetivo. Escríbelo con más detalle o ponlo a mano.');
        }
        const resultados = await this.vivo.conValores(
            storeId,
            entendido.results.map((r) => ({ title: r.title, current: 0, target: r.target, unit: r.unit, ...(r.fuente ? { fuente: r.fuente } : {}) })),
            entendido.dueDate,
        );
        return {
            title: entendido.title,
            dueDate: entendido.dueDate,
            canales,
            results: resultados.map((r, i) => ({ ...r, avance: avanceDeResultado(r), motivo: entendido.results[i].motivo })),
        };
    }

    /**
     * Guardar el objetivo. La agencia lo deja en vigor al momento; el cliente lo deja como propuesta que la agencia aprueba (o
     * devuelve con un comentario) antes de que cambie lo que se ve y se mide.
     */
    async proponerObjetivo(userId: string, storeId: string, dto: ObjetivoDto) {
        await this.estrategia.exigirGestionada(storeId);
        if (await this.estrategia.esAgencia(userId, storeId)) return this.guardarObjetivo(userId, storeId, dto);
        const title = dto.title.trim();
        if (title.length < 3) throw new BadRequestException('Escribe el objetivo.');
        const autor = await this.users?.findOne({ where: { id: userId }, select: { id: true, name: true, lastName: true } });
        const propuesta: PropuestaDeObjetivo = {
            title,
            dueDate: dto.dueDate ?? null,
            results: this.limpiarResultados(dto.results),
            proposedById: userId,
            proposedByName: autor ? `${autor.name ?? ''} ${autor.lastName ?? ''}`.trim() : null,
            proposedAt: new Date().toISOString(),
            status: 'pendiente',
            comment: null,
        };
        const fila = (await this.objetivos.findOne({ where: { store: { id: storeId } } })) ?? this.objetivos.create({ store: { id: storeId } as Store, title: '', dueDate: null, results: [] });
        fila.proposal = propuesta;
        await this.objetivos.save(fila);
        void this.avisarAlEquipo(storeId, propuesta);
        return this.plan(userId, storeId);
    }

    /** La agencia aprueba la propuesta del cliente (pasa a ser el objetivo) o la devuelve con lo que hay que cambiar. */
    async decidirPropuesta(userId: string, storeId: string, aprobar: boolean, comentario?: string) {
        await this.estrategia.exigirAgencia(userId, storeId);
        const fila = await this.objetivos.findOne({ where: { store: { id: storeId } } });
        const p = fila?.proposal;
        if (!fila || !p || p.status !== 'pendiente') throw new BadRequestException('No hay una propuesta esperando aprobación.');
        const texto = (comentario ?? '').trim() || null;
        if (!aprobar && !texto) throw new BadRequestException('Escribe qué hay que cambiar.');
        if (aprobar) {
            fila.title = p.title;
            fila.dueDate = p.dueDate;
            fila.results = p.results;
            fila.proposal = null;
        } else {
            fila.proposal = { ...p, status: 'rechazada', comment: texto };
        }
        await this.objetivos.save(fila);
        void this.avisarAlAutor(storeId, p, aprobar, texto);
        return this.plan(userId, storeId);
    }

    private lineasDe(p: PropuestaDeObjetivo): string[] {
        return p.results.map((r) => `${r.title}: meta ${r.target}${r.unit ? ` ${r.unit}` : ''}${r.fuente ? ' (se mide solo)' : ''}`);
    }

    private async avisarAlEquipo(storeId: string, p: PropuestaDeObjetivo) {
        try {
            const store = await this.objetivos.manager.findOne(Store, { where: { id: storeId }, select: { id: true, name: true } });
            for (const correo of (await this.solicitudes?.destinatarios(storeId)) ?? []) {
                await this.mail?.sendObjetivo(correo, {
                    storeName: store?.name ?? 'una tienda',
                    subject: `Objetivo propuesto por ${store?.name ?? 'un cliente'}: ${p.title}`,
                    heading: 'Objetivo por aprobar',
                    intro: `${p.proposedByName ?? 'El cliente'} propuso este objetivo. Hasta que lo apruebes sigue vigente el anterior.`,
                    title: p.title,
                    lines: this.lineasDe(p),
                    comment: null,
                }).catch((e) => this.logger.error(`No se pudo avisar a ${correo}: ${e?.message}`));
            }
        } catch (e: any) {
            this.logger.error(`No se pudo avisar del objetivo propuesto: ${e?.message}`);
        }
    }

    private async avisarAlAutor(storeId: string, p: PropuestaDeObjetivo, aprobado: boolean, comentario: string | null) {
        try {
            const autor = p.proposedById ? await this.users?.findOne({ where: { id: p.proposedById }, select: { id: true, email: true } }) : null;
            if (!autor?.email) return;
            const store = await this.objetivos.manager.findOne(Store, { where: { id: storeId }, select: { id: true, name: true } });
            await this.mail?.sendObjetivo(autor.email, {
                storeName: store?.name ?? 'tu tienda',
                subject: aprobado ? `Tu objetivo quedó aprobado: ${p.title}` : `Hay que ajustar tu objetivo: ${p.title}`,
                heading: aprobado ? 'Objetivo aprobado' : 'Objetivo devuelto',
                intro: aprobado ? 'La agencia aprobó tu objetivo. Desde ahora es el que se mide.' : 'La agencia pidió cambios antes de aprobarlo.',
                title: p.title,
                lines: this.lineasDe(p),
                comment: comentario,
            });
        } catch (e: any) {
            this.logger.error(`No se pudo avisar de la decisión sobre el objetivo: ${e?.message}`);
        }
    }

    private async proyecto(storeId: string, id: string): Promise<StrategyProject> {
        const p = UUID.test(id ?? '') ? await this.proyectos.findOne({ where: { id, store: { id: storeId } }, relations: { owner: true } }) : null;
        if (!p) throw new NotFoundException('Proyecto no encontrado.');
        return p;
    }

    private async aplicar(userId: string, storeId: string, p: StrategyProject, dto: ActualizarProyectoDto): Promise<void> {
        if (dto.name !== undefined) {
            if (dto.name.trim().length < 3) throw new BadRequestException('Ponle un nombre al proyecto.');
            p.name = dto.name.trim();
        }
        if (dto.ownerId !== undefined) p.owner = await this.estrategia.responsableDeProyecto(userId, storeId, dto.ownerId);
        if (dto.startDate !== undefined) p.startDate = dto.startDate;
        if (dto.endDate !== undefined) p.endDate = dto.endDate;
        if (p.startDate && p.endDate && p.endDate < p.startDate) throw new BadRequestException('La fecha final no puede ser anterior al inicio.');
    }

    async crearProyecto(userId: string, storeId: string, dto: CrearProyectoDto) {
        await this.estrategia.exigirAgencia(userId, storeId);
        const p = this.proyectos.create({ store: { id: storeId } as Store, owner: null as User | null, startDate: null, endDate: null });
        await this.aplicar(userId, storeId, p, dto);
        await this.proyectos.save(p);
        return this.plan(userId, storeId);
    }

    async actualizarProyecto(userId: string, storeId: string, id: string, dto: ActualizarProyectoDto) {
        await this.estrategia.exigirAgencia(userId, storeId);
        const p = await this.proyecto(storeId, id);
        await this.aplicar(userId, storeId, p, dto);
        await this.proyectos.save(p);
        return this.plan(userId, storeId);
    }

    /** Borrar un proyecto no borra sus pendientes: quedan sueltos. */
    async eliminarProyecto(userId: string, storeId: string, id: string) {
        await this.estrategia.exigirAgencia(userId, storeId);
        const p = await this.proyecto(storeId, id);
        await this.proyectos.delete({ id: p.id });
        return this.plan(userId, storeId);
    }
}
