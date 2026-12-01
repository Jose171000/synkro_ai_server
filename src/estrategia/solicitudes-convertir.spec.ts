import { SolicitudesService } from './solicitudes.service';

const S = '55555555-5555-4555-8555-555555555555';
const P = '66666666-6666-4666-8666-666666666666';

function armar(opciones: { managed?: boolean; admin?: boolean; asignado?: boolean; conTarea?: boolean; proyectoDeLaTienda?: boolean } = {}) {
    const actualizaciones: any[] = [];
    const solicitud = {
        id: S, type: 'otra', title: 'Subir fotos', description: 'x', urgency: 'normal', status: 'recibida', createdBy: { name: 'José' }, createdAt: new Date(), closedAt: null,
        task: opciones.conTarea === false ? null : { id: 't1', project: null },
    };
    const solicitudes: any = { findOne: async () => solicitud };
    const tareas: any = { update: async (...a: any[]) => { actualizaciones.push(a); } };
    const stores: any = { findOne: async () => ({ id: 's1', managed: opciones.managed ?? true }) };
    const asignaciones: any = { exist: async () => opciones.asignado ?? false };
    const users: any = { findOne: async () => ({ id: 'u1', role: opciones.admin ? 'admin' : 'user' }) };
    const proyectos: any = { findOne: async () => (opciones.proyectoDeLaTienda === false ? null : { id: P, name: 'Catálogo' }) };
    return { servicio: new SolicitudesService(solicitudes, tareas, stores, asignaciones, users, proyectos, {} as any), actualizaciones };
}

describe('pasar una solicitud a un proyecto', () => {
    it('la agencia mueve el pendiente de la solicitud al proyecto', async () => {
        const { servicio, actualizaciones } = armar({ admin: true });
        const r = await servicio.convertir('u1', 's1', S, P);
        expect(actualizaciones).toEqual([[{ id: 't1' }, { project: { id: P } }]]);
        expect(r.task).toEqual({ id: 't1', projectId: P, projectName: 'Catálogo' });
    });

    it('un responsable asignado también puede; un cliente no', async () => {
        await expect(armar({ asignado: true }).servicio.convertir('u1', 's1', S, P)).resolves.toBeDefined();
        await expect(armar().servicio.convertir('u1', 's1', S, P)).rejects.toThrow('Solo el equipo de Synkro');
    });

    it('rechaza una tienda sin gestión, una solicitud sin pendiente, un proyecto ajeno y ids inválidos', async () => {
        await expect(armar({ admin: true, managed: false }).servicio.convertir('u1', 's1', S, P)).rejects.toThrow('no está en gestión');
        await expect(armar({ admin: true, conTarea: false }).servicio.convertir('u1', 's1', S, P)).rejects.toThrow('no tiene un pendiente');
        await expect(armar({ admin: true, proyectoDeLaTienda: false }).servicio.convertir('u1', 's1', S, P)).rejects.toThrow('no es de esta tienda');
        await expect(armar({ admin: true }).servicio.convertir('u1', 's1', 'xx', P)).rejects.toThrow('no encontrada');
    });
});
