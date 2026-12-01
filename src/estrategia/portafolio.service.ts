import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, Repository } from 'typeorm';
import { ClientProfile } from '../admin/entities/client-profile.entity';
import { Meeting } from '../reuniones/entities/meeting.entity';
import { Store } from '../stores/entities/store.entity';
import { StoreAssignment } from '../stores/entities/store-assignment.entity';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../users/user-role';
import { StrategyObjective } from './entities/strategy-objective.entity';
import { StrategyProject } from './entities/strategy-project.entity';
import { StrategyRequest } from './entities/strategy-request.entity';
import { StrategyTask } from './entities/strategy-task.entity';
import { estaVencida, hoyEnLima, resumenDeTareas } from './estrategia.service';
import { avanceDeObjetivo, proyectoEnRiesgo } from './plan.service';
import { ResultadosEnVivo } from './resultados-en-vivo';

const DIA = 24 * 3600 * 1000;
const DESFASE_LIMA = 5 * 3600 * 1000;

const nombreDe = (u?: { name?: string; lastName?: string } | null) => (u ? `${u.name ?? ''} ${u.lastName ?? ''}`.trim() : '');

/** De lunes a domingo, en hora de Lima, la semana de `ahora`. */
export function semanaDeLima(ahora = new Date()): { desde: Date; hasta: Date } {
    const local = new Date(ahora.getTime() - DESFASE_LIMA);
    const medianoche = Math.floor(local.getTime() / DIA) * DIA;
    const lunes = medianoche - ((local.getUTCDay() + 6) % 7) * DIA;
    return { desde: new Date(lunes + DESFASE_LIMA), hasta: new Date(lunes + 7 * DIA + DESFASE_LIMA) };
}

const promedio = (valores: (number | null)[]) => {
    const con = valores.filter((v): v is number => v !== null);
    return con.length ? Math.round(con.reduce((t, v) => t + v, 0) / con.length) : null;
};

/**
 * El portafolio de la agencia: cuentas con sus tiendas, cifras generales y carga por responsable. El superadmin ve todas las
 * tiendas, gestionadas o no; un responsable, solo las gestionadas que tiene a cargo.
 */
@Injectable()
export class PortafolioService {
    constructor(
        @InjectRepository(Store) private readonly stores: Repository<Store>,
        @InjectRepository(StoreAssignment) private readonly asignaciones: Repository<StoreAssignment>,
        @InjectRepository(User) private readonly users: Repository<User>,
        @InjectRepository(ClientProfile) private readonly perfiles: Repository<ClientProfile>,
        @InjectRepository(StrategyTask) private readonly tareas: Repository<StrategyTask>,
        @InjectRepository(StrategyObjective) private readonly objetivos: Repository<StrategyObjective>,
        @InjectRepository(StrategyProject) private readonly proyectos: Repository<StrategyProject>,
        @InjectRepository(StrategyRequest) private readonly solicitudes: Repository<StrategyRequest>,
        @InjectRepository(Meeting) private readonly reuniones: Repository<Meeting>,
        private readonly vivo: ResultadosEnVivo,
    ) { }

    async resumen(userId: string, ahora = new Date()) {
        const superadmin = (await this.users.findOne({ where: { id: userId }, select: { id: true, role: true } }))?.role === UserRole.ADMIN;
        const aCargo = superadmin ? [] : await this.asignaciones.find({ where: { user: { id: userId }, store: { managed: true } }, relations: { store: true } });
        const tiendas = superadmin || aCargo.length
            ? await this.stores.find({
                where: superadmin ? {} : { managed: true, id: In(aCargo.map((a) => a.store.id)) },
                relations: { owner: true },
                order: { name: 'ASC' },
            })
            : [];
        const ids = tiendas.map((t) => t.id);
        const duenos = [...new Set(tiendas.map((t) => t.owner?.id).filter(Boolean))] as string[];
        const enEstas = { store: { id: In(ids) } };

        const [perfiles, responsables, tareas, objetivos, proyectos, solicitudes, porVenir, deLaSemana] = ids.length
            ? await Promise.all([
                this.perfiles.find({ where: { user: { id: In(duenos) } }, relations: { user: true } }),
                this.asignaciones.find({ where: enEstas, relations: { store: true, user: true }, order: { principal: 'DESC', createdAt: 'ASC' } }),
                this.tareas.find({ where: enEstas, relations: { store: true, project: true } }),
                this.objetivos.find({ where: enEstas, relations: { store: true } }),
                this.proyectos.find({ where: enEstas, relations: { store: true, owner: true } }),
                this.solicitudes.find({ where: { ...enEstas, status: In(['recibida', 'en_proceso']) }, relations: { store: true } }),
                this.reuniones.find({ where: { ...enEstas, status: 'agendada', endAt: MoreThan(ahora) }, relations: { store: true }, order: { startAt: 'ASC' } }),
                this.reuniones.find({ where: { ...enEstas, status: 'agendada', startAt: MoreThan(semanaDeLima(ahora).desde) }, relations: { store: true } }),
            ])
            : [[], [], [], [], [], [], [], []] as [ClientProfile[], StoreAssignment[], StrategyTask[], StrategyObjective[], StrategyProject[], StrategyRequest[], Meeting[], Meeting[]];

        const hoy = hoyEnLima(ahora);
        const proyectosConEstado = proyectos.map((p) => {
            const suyas = tareas.filter((t) => t.project?.id === p.id);
            const avance = suyas.length ? Math.round((suyas.filter((t) => t.status === 'listo').length / suyas.length) * 100) : null;
            return {
                storeId: p.store.id,
                owner: p.owner,
                terminado: avance === 100,
                enRiesgo: proyectoEnRiesgo(p, avance, suyas.some((t) => estaVencida(t, hoy)), hoy),
            };
        });

        // El avance de un objetivo con resultados que se miden solos se calcula con los datos de hoy.
        const delObjetivoDe = new Map<string, number | null>();
        await Promise.all(objetivos.filter((o) => o.title && o.store.managed !== false).map(async (o) => {
            delObjetivoDe.set(o.store.id, avanceDeObjetivo(await this.vivo.conValores(o.store.id, o.results, o.dueDate, ahora)));
        }));

        const filas = tiendas.map((s) => {
            // Sin gestión no se muestra nada de lo que quedó de antes (reaparece si vuelve).
            const suyas = s.managed ? tareas.filter((t) => t.store.id === s.id) : [];
            const susProyectos = s.managed ? proyectosConEstado.filter((p) => p.storeId === s.id) : [];
            const resumen = resumenDeTareas(suyas, hoy);
            const delObjetivo = s.managed ? delObjetivoDe.get(s.id) ?? null : null;
            const susSolicitudes = solicitudes.filter((x) => x.store.id === s.id);
            return {
                ownerId: s.owner?.id ?? '',
                id: s.id,
                name: s.name,
                managed: s.managed,
                responsables: s.managed
                    ? responsables.filter((a) => a.store.id === s.id).map((a) => ({ userId: a.user.id, name: nombreDe(a.user), principal: a.principal }))
                    : [],
                ...resumen,
                /** El del objetivo; sin objetivo, el de los pendientes. */
                avance: delObjetivo ?? resumen.avance,
                avanceDelObjetivo: delObjetivo !== null,
                proyectos: susProyectos.filter((p) => !p.terminado).length,
                enRiesgo: resumen.vencidas > 0 || susProyectos.some((p) => p.enRiesgo),
                proximaReunion: porVenir.find((m) => m.store.id === s.id)?.startAt ?? null,
                solicitudes: susSolicitudes.length,
                pidioGestion: !s.managed && susSolicitudes.some((x) => x.type === 'cambiar_plan'),
            };
        });

        const cuentas = duenos.map((id) => {
            const dueno = tiendas.find((t) => t.owner?.id === id)!.owner;
            const perfil = perfiles.find((p) => p.user?.id === id);
            const suyas = filas.filter((f) => f.ownerId === id);
            return {
                id,
                name: perfil?.businessName || dueno.nameCompany || nombreDe(dueno),
                ruc: perfil?.ruc || null,
                avance: promedio(suyas.filter((f) => f.managed).map((f) => f.avance)),
                tiendas: suyas.map(({ ownerId: _, ...f }) => f),
            };
        }).sort((a, b) => a.name.localeCompare(b.name, 'es'));

        const carga = new Map<string, { userId: string; name: string; proyectos: number }>();
        for (const a of responsables.filter((x) => x.store.managed)) carga.set(a.user.id, { userId: a.user.id, name: nombreDe(a.user), proyectos: 0 });
        const gestionadas = new Set(tiendas.filter((t) => t.managed).map((t) => t.id));
        for (const p of proyectosConEstado) {
            if (p.terminado || !p.owner || !gestionadas.has(p.storeId)) continue;
            const fila = carga.get(p.owner.id) ?? { userId: p.owner.id, name: nombreDe(p.owner), proyectos: 0 };
            carga.set(p.owner.id, { ...fila, proyectos: fila.proyectos + 1 });
        }

        const { hasta } = semanaDeLima(ahora);
        const suma = (f: (x: (typeof filas)[number]) => number) => filas.reduce((t, x) => t + f(x), 0);
        return {
            superadmin,
            cifras: {
                cuentas: cuentas.length,
                gestionadas: filas.filter((f) => f.managed).length,
                soloSync: filas.filter((f) => !f.managed).length,
                proyectos: suma((f) => f.proyectos),
                enRiesgo: filas.filter((f) => f.enRiesgo).length,
                aprobaciones: suma((f) => f.porEstado.revision_cliente),
                solicitudes: solicitudes.filter((x) => x.status === 'recibida').length,
                reunionesSemana: deLaSemana.filter((m) => m.startAt < hasta).length,
            },
            cuentas,
            carga: [...carga.values()].sort((a, b) => b.proyectos - a.proyectos || a.name.localeCompare(b.name, 'es')),
        };
    }
}
