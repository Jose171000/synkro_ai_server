import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Store } from '../stores/entities/store.entity';
import { User } from '../users/entities/user.entity';
import { ActualizarProyectoDto, CrearProyectoDto, ObjetivoDto } from './dto/plan.dto';
import { ResultadoClave, StrategyObjective } from './entities/strategy-objective.entity';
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
    ) { }

    async plan(userId: string, storeId: string, comoCliente = false) {
        await this.estrategia.exigirGestionada(storeId);
        const agencia = !comoCliente && (await this.estrategia.esAgencia(userId, storeId));
        const [objetivo, proyectos, tareas] = await Promise.all([
            this.objetivos.findOne({ where: { store: { id: storeId } } }),
            this.proyectos.find({ where: { store: { id: storeId } }, relations: { owner: true }, order: { createdAt: 'ASC' } }),
            // El cliente solo cuenta lo que ve: las cifras no revelan que hay pendientes ocultos.
            this.tareas.find({ where: { store: { id: storeId }, ...(agencia ? {} : { visibleToClient: true }) }, relations: { project: true } }),
        ]);
        return {
            agencia,
            objetivo: objetivo
                ? {
                    title: objetivo.title,
                    dueDate: objetivo.dueDate,
                    avance: avanceDeObjetivo(objetivo.results),
                    results: objetivo.results.map((r) => ({ ...r, avance: avanceDeResultado(r) })),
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
        objetivo.results = dto.results.map((r) => ({ title: r.title.trim(), current: r.current, target: r.target, ...(r.unit?.trim() ? { unit: r.unit.trim() } : {}) }));
        await this.objetivos.save(objetivo);
        return this.plan(userId, storeId);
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
