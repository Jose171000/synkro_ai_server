import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { StoreProject } from '../admin/entities/store-project.entity';
import { Payment } from '../admin/entities/payment.entity';
import { Store } from '../stores/entities/store.entity';
import { DIAS_HABILES_POR_DEFECTO, situacionDeProyecto, SituacionDeProyecto } from '../admin/proyectos';
import { CreateStoreProjectDto, UpdateStoreProjectDto } from './dto/store-project.dto';

export interface ProyectoDeTienda extends SituacionDeProyecto {
    id: string;
    nombre: string;
    moneda: string;
    monto: number;
    incluyeIgv: boolean;
    porcentajeInicial: number;
    inicio: string | null;
    diasDePlazo: number;
    fechaLimiteManual: string | null;
    entregadoEl: string | null;
    notas: string | null;
    pagos: number;
}

/** Los proyectos de pago único: alta, cambios y su situación (entrega y saldo). */
@Injectable()
export class ProyectosService {
    constructor(
        @InjectRepository(StoreProject) private readonly proyectos: Repository<StoreProject>,
        @InjectRepository(Payment) private readonly pagos: Repository<Payment>,
        @InjectRepository(Store) private readonly tiendas: Repository<Store>,
    ) { }

    /** Los proyectos de varias tiendas, cada uno con lo que se le ha pagado. Primero los abiertos, por fecha límite. */
    async porTienda(storeIds: string[], hoy: string): Promise<Map<string, ProyectoDeTienda[]>> {
        const salida = new Map<string, ProyectoDeTienda[]>();
        if (!storeIds.length) return salida;
        const filas = await this.proyectos.find({ where: { store: { id: In(storeIds) } }, relations: { store: true }, order: { createdAt: 'DESC' } });
        if (!filas.length) return salida;
        const pagos = await this.pagos.find({ where: { projectId: In(filas.map((p) => p.id)) }, select: { id: true, projectId: true, amount: true } });
        for (const p of filas) {
            const suyos = pagos.filter((x) => x.projectId === p.id);
            const item: ProyectoDeTienda = {
                id: p.id,
                nombre: p.name,
                moneda: p.currency,
                monto: Number(p.amount),
                incluyeIgv: p.includesIgv,
                porcentajeInicial: Number(p.upfrontPercent),
                inicio: p.startDate,
                diasDePlazo: p.businessDays,
                fechaLimiteManual: p.dueDate,
                entregadoEl: p.deliveredAt,
                notas: p.notes,
                pagos: suyos.length,
                ...situacionDeProyecto(p, suyos.reduce((s, x) => s + Number(x.amount), 0), hoy),
            };
            salida.set(p.store.id, [...(salida.get(p.store.id) ?? []), item]);
        }
        for (const lista of salida.values()) {
            lista.sort((a, b) => Number(b.abierto) - Number(a.abierto) || String(a.fechaLimite ?? '9999').localeCompare(String(b.fechaLimite ?? '9999')));
        }
        return salida;
    }

    async crear(storeId: string, dto: CreateStoreProjectDto) {
        const tienda = await this.tiendas.findOne({ where: { id: storeId } });
        if (!tienda) throw new NotFoundException('Tienda no encontrada');
        const guardado = await this.proyectos.save(this.proyectos.create({
            store: { id: storeId } as any,
            name: dto.name.trim(),
            amount: dto.amount,
            includesIgv: dto.includesIgv ?? false,
            upfrontPercent: dto.upfrontPercent ?? 100,
            currency: tienda.planCurrency || 'PEN',
            startDate: dto.startDate ?? null,
            businessDays: dto.businessDays ?? DIAS_HABILES_POR_DEFECTO,
            dueDate: dto.dueDate ?? null,
            deliveredAt: dto.deliveredAt ?? null,
            notes: dto.notes ?? null,
        }));
        return { id: guardado.id };
    }

    async actualizar(id: string, dto: UpdateStoreProjectDto) {
        const p = await this.uno(id);
        const cambios: [keyof UpdateStoreProjectDto, keyof StoreProject][] = [
            ['name', 'name'], ['amount', 'amount'], ['includesIgv', 'includesIgv'], ['upfrontPercent', 'upfrontPercent'], ['startDate', 'startDate'],
            ['businessDays', 'businessDays'], ['dueDate', 'dueDate'], ['deliveredAt', 'deliveredAt'], ['notes', 'notes'],
        ];
        for (const [de, a] of cambios) if (dto[de] !== undefined) (p as any)[a] = dto[de];
        await this.proyectos.save(p);
        return { id };
    }

    /** Un proyecto con pagos no se borra: se perdería a qué correspondían. */
    async eliminar(id: string) {
        const p = await this.uno(id);
        if (await this.pagos.count({ where: { projectId: id } })) throw new BadRequestException('Este proyecto ya tiene pagos registrados: no se puede eliminar.');
        await this.proyectos.remove(p);
        return { message: 'Proyecto eliminado' };
    }

    /** El proyecto de esa tienda al que se le va a anotar un pago. */
    async deLaTienda(id: string, storeId: string) {
        const p = await this.proyectos.findOne({ where: { id, store: { id: storeId } } });
        if (!p) throw new NotFoundException('Proyecto no encontrado en esta tienda');
        return p;
    }

    /** Con el primer pago empieza a correr el plazo. */
    async iniciarPlazo(proyecto: StoreProject, pagadoEl: string) {
        if (proyecto.startDate) return;
        await this.proyectos.update({ id: proyecto.id }, { startDate: pagadoEl.slice(0, 10) });
    }

    private async uno(id: string) {
        const p = await this.proyectos.findOne({ where: { id } });
        if (!p) throw new NotFoundException('Proyecto no encontrado');
        return p;
    }
}
