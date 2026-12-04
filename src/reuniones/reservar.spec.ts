import { ReunionesService } from './reuniones.service';

const lunes = new Date('2026-12-07T15:00:00Z'); // 10:00 en Lima

function armar(opciones: { equipo?: any[]; tareas?: any[]; libres?: Date[] } = {}) {
    const guardadas: any[] = [];
    const eventos: any[] = [];
    const reuniones: any = {
        count: async () => 0,
        find: async () => [],
        save: async (m: any) => { guardadas.push(m); return { ...m, id: 'm1' }; },
        create: (m: any) => m,
        update: async () => undefined,
        delete: async () => undefined,
        findOne: async () => ({ id: 'm1', reason: 'asesoria', startAt: guardadas[0].startAt, endAt: guardadas[0].endAt, createdBy: { name: 'Ana' }, withUser: guardadas[0].withUser ? { name: 'Luis', lastName: 'Paz' } : null, taskId: guardadas[0].taskId, topic: guardadas[0].topic, status: 'agendada' }),
    };
    const stores: any = { findOne: async () => ({ id: 's1', name: 'Tienda', managed: true }) };
    const asignaciones: any = {
        find: async () => opciones.equipo ?? [{ principal: true, user: { id: 'u-luis', name: 'Luis', lastName: 'Paz', email: 'luis@x.pe' } }],
        findOne: async () => ({ user: { email: 'principal@x.pe' } }),
    };
    const users: any = { findOne: async ({ where }: any) => ({ id: where.id, name: 'Luis', lastName: 'Paz', email: where.id === 'u-luis' ? 'luis@x.pe' : 'ana@x.pe' }) };
    const tareas: any = { find: async () => opciones.tareas ?? [{ id: 't1', title: 'Subir catálogo', status: 'en_curso' }, { id: 't2', title: 'Ya hecha', status: 'listo' }] };
    const google: any = { ocupados: async () => [], crearEvento: async (e: any) => { eventos.push(e); return { eventId: 'e', meetCode: null, meetUrl: 'https://meet' }; }, disponible: async () => true };
    const servicio = new ReunionesService(reuniones, stores, asignaciones, users, tareas, google);
    jest.spyOn(servicio, 'horarios').mockImplementation(async (_a?: Date, minutos?: number) => (opciones.libres ?? [lunes]).filter(() => minutos !== 999));
    return { servicio, guardadas, eventos };
}

describe('reservar con opciones', () => {
    it('guarda con quién, la tarea y el tema, y los pone en la invitación', async () => {
        const { servicio, guardadas, eventos } = armar();
        const r = await servicio.reservar('u-ana', 's1', lunes.toISOString(), 'asesoria', { minutos: 60, conQuien: 'u-luis', tareaId: 't1', tema: '  Revisar fotos  ' });
        expect(guardadas[0]).toMatchObject({ taskId: 't1', topic: 'Revisar fotos', withUser: { id: 'u-luis' } });
        expect(guardadas[0].endAt.getTime() - guardadas[0].startAt.getTime()).toBe(60 * 60 * 1000);
        expect(eventos[0].invitados).toEqual(['ana@x.pe', 'luis@x.pe']);
        expect(eventos[0].descripcion).toContain('Tarea relacionada: Subir catálogo');
        expect(eventos[0].descripcion).toContain('Quiere tratar: Revisar fotos');
        expect(r).toMatchObject({ minutes: 60, withName: 'Luis Paz', taskTitle: 'Subir catálogo', topic: 'Revisar fotos' });
    });

    it('sin opciones se comporta como antes: 30 minutos y se invita al principal', async () => {
        const { servicio, guardadas, eventos } = armar();
        await servicio.reservar('u-ana', 's1', lunes.toISOString(), 'asesoria');
        expect(guardadas[0].endAt.getTime() - guardadas[0].startAt.getTime()).toBe(30 * 60 * 1000);
        expect(eventos[0].invitados).toEqual(['ana@x.pe', 'principal@x.pe']);
    });

    it('rechaza a alguien que no atiende la tienda, una tarea hecha o ajena y una duración sin horario', async () => {
        const { servicio } = armar();
        await expect(servicio.reservar('u-ana', 's1', lunes.toISOString(), 'asesoria', { conQuien: 'otro' })).rejects.toThrow('no atiende');
        await expect(servicio.reservar('u-ana', 's1', lunes.toISOString(), 'asesoria', { tareaId: 't2' })).rejects.toThrow('Esa tarea');
        await expect(servicio.reservar('u-ana', 's1', lunes.toISOString(), 'asesoria', { tareaId: 'ajena' })).rejects.toThrow('Esa tarea');
        const sinHueco = armar({ libres: [] });
        await expect(sinHueco.servicio.reservar('u-ana', 's1', lunes.toISOString(), 'asesoria', { minutos: 60 })).rejects.toThrow('ya no está libre');
    });
});

describe('lo que pide la pantalla de reuniones', () => {
    it('la consulta de tareas incluye en el select la columna por la que ordena (si falta, la base responde error)', async () => {
        const { servicio } = armar();
        const consultas: any[] = [];
        (servicio as any).tareas = { find: async (o: any) => { consultas.push(o); return []; } };
        (servicio as any).google.disponible = async () => true;
        await servicio.listar('s1');
        expect(consultas.length).toBeGreaterThan(0);
        for (const o of consultas) for (const columna of Object.keys(o.order ?? {})) expect(o.select).toHaveProperty(columna, true);
    });
});
