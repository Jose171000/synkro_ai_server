import { CheckinsService } from './checkins.service';

const P = '11111111-1111-4111-8111-111111111111';
const C = '22222222-2222-4222-8222-222222222222';
// Miércoles 2 de diciembre de 2026, 10:00 en Lima.
const AHORA = new Date('2026-12-02T10:00:00-05:00');

function armar(opciones: { agencia?: boolean; checkins?: any[]; respuestas?: any[]; yaRespondio?: any; cuantos?: number; reclamar?: boolean } = {}) {
    const guardados: any[] = [];
    const respuestasGuardadas: any[] = [];
    const cambios: any[] = [];
    const enviados: any[] = [];
    const checkins: any = {
        find: async () => opciones.checkins ?? [],
        findOne: async () => (opciones.checkins ?? [])[0] ?? null,
        count: async () => opciones.cuantos ?? 0,
        create: (x: any) => x,
        save: async (x: any) => { guardados.push(x); return { ...x, id: 'nuevo' }; },
        delete: async () => ({ affected: 1 }),
        createQueryBuilder: () => {
            const qb: any = { update: () => qb, set: (v: any) => { cambios.push(v); return qb; }, where: () => qb, execute: async () => ({ affected: opciones.reclamar === false ? 0 : 1 }) };
            return qb;
        },
    };
    const respuestas: any = {
        find: async () => opciones.respuestas ?? [],
        findOne: async () => opciones.yaRespondio ?? null,
        create: (x: any) => x,
        save: async (x: any) => { respuestasGuardadas.push(x); return { ...x, id: 'r-nueva' }; },
        update: async (...a: any[]) => { respuestasGuardadas.push({ actualizada: a }); },
    };
    const proyectos: any = { findOne: async ({ where }: any) => (where.id === P ? { id: P, name: 'Catálogo' } : null) };
    const estrategia: any = { exigirGestionada: async () => undefined, esAgencia: async () => opciones.agencia ?? false };
    const miembros: any = { find: async () => [{ role: 'owner', customRole: null, user: { email: 'Jose@casa.pe', isActive: true } }, { role: 'viewer', customRole: null, user: { email: 'lector@casa.pe', isActive: true } }] };
    const asignaciones: any = { find: async () => [{ user: { email: 'marta@synkro.pe', isActive: true } }] };
    const mail: any = { sendAvisoDeEstrategia: async (correo: string, datos: any) => { enviados.push({ correo, datos }); } };
    return { servicio: new CheckinsService(checkins, respuestas, proyectos, {} as any, estrategia, miembros, asignaciones, mail), guardados, respuestasGuardadas, cambios, enviados };
}

describe('preparar check-ins', () => {
    it('solo la agencia; la pregunta y el día se validan, y hay un tope por proyecto', async () => {
        await expect(armar().servicio.crear('u1', 's1', P, { question: '¿Cómo va?', weekday: 1 })).rejects.toThrow('Solo el equipo');
        const { servicio } = armar({ agencia: true });
        await expect(servicio.crear('u1', 's1', P, { question: ' ¿? ', weekday: 1 })).rejects.toThrow('pregunta');
        await expect(servicio.crear('u1', 's1', P, { question: '¿Cómo va el lote 3?', weekday: 9 })).rejects.toThrow('día');
        await expect(armar({ agencia: true, cuantos: 3 }).servicio.crear('u1', 's1', P, { question: '¿Cómo va el lote 3?', weekday: 1 })).rejects.toThrow('hasta 3');
    });

    it('nace con la ronda de hoy ya marcada, para que el primer aviso salga la próxima vez que toque', async () => {
        const { servicio, guardados } = armar({ agencia: true });
        await servicio.crear('u1', 's1', P, { question: '  ¿Cómo va el lote 3?  ', weekday: 1 }, AHORA);
        expect(guardados[0]).toMatchObject({ question: '¿Cómo va el lote 3?', weekday: 1, lastRound: '2026-11-30' });
    });
});

describe('responder', () => {
    const checkin = { id: C, weekday: 1, question: '¿Cómo va?' };

    it('el cliente necesita el permiso; la agencia no', async () => {
        await expect(armar({ checkins: [checkin] }).servicio.responder('u1', 's1', P, C, '60 %', ['estrategia.ver'], AHORA)).rejects.toThrow('no puede responder');
        const cliente = armar({ checkins: [checkin] });
        await cliente.servicio.responder('u1', 's1', P, C, '60 % listo', ['solicitudes.crear'], AHORA);
        expect(cliente.respuestasGuardadas[0]).toMatchObject({ side: 'cliente', round: '2026-11-30', body: '60 % listo' });
        const agencia = armar({ checkins: [checkin], agencia: true });
        await agencia.servicio.responder('u1', 's1', P, C, 'Sin bloqueos', [], AHORA);
        expect(agencia.respuestasGuardadas[0]).toMatchObject({ side: 'synkro' });
    });

    it('si ya había respondido en la ronda, cambia su respuesta en vez de repetirla', async () => {
        const { servicio, respuestasGuardadas } = armar({ checkins: [checkin], agencia: true, yaRespondio: { id: 'r1' } });
        await expect(servicio.responder('u1', 's1', P, C, 'Mejor así', [], AHORA)).resolves.toEqual({ id: 'r1', cambiada: true });
        expect(respuestasGuardadas).toEqual([{ actualizada: [{ id: 'r1' }, { body: 'Mejor así' }] }]);
    });

    it('rechaza una respuesta vacía y un check-in que no existe', async () => {
        await expect(armar({ checkins: [checkin], agencia: true }).servicio.responder('u1', 's1', P, C, '   ', [], AHORA)).rejects.toThrow('Escribe tu respuesta');
        await expect(armar({ agencia: true }).servicio.responder('u1', 's1', P, C, 'hola', [], AHORA)).rejects.toThrow('Check-in no encontrado');
    });
});

describe('ver', () => {
    it('separa las respuestas de esta ronda y de la anterior, y marca las mías', async () => {
        const r = (id: string, round: string, autor: string) => ({ id, round, body: id, side: 'synkro', createdAt: new Date('2026-12-01T10:00:00Z'), author: { id: autor, name: 'Ana', lastName: 'Paz' }, checkin: { id: C } });
        const { servicio } = armar({ agencia: true, checkins: [{ id: C, weekday: 1, question: '¿Cómo va?', createdAt: new Date() }], respuestas: [r('hoy', '2026-11-30', 'u1'), r('antes', '2026-11-23', 'u2')] });
        const v = await servicio.ver('u1', 's1', P, AHORA);
        expect(v.puedeGestionar).toBe(true);
        expect(v.checkins[0]).toMatchObject({ cuando: 'cada lunes a las 9:00', ronda: '2026-11-30' });
        expect(v.checkins[0].respuestas.map((x: any) => [x.id, x.mia])).toEqual([['hoy', true]]);
        expect(v.checkins[0].anteriores.map((x: any) => x.id)).toEqual(['antes']);
    });
});

describe('avisos por correo', () => {
    // Lunes 7 de diciembre, 09:05 en Lima: ya empezó la ronda nueva.
    const LUNES_9 = new Date('2026-12-07T09:05:00-05:00');
    const viejo = { id: C, weekday: 1, question: '¿Cómo va el lote 3?', lastRound: '2026-11-30', project: { name: 'Catálogo' }, store: { id: 's1', name: 'Casa Norte' } };

    it('manda el aviso al equipo y al cliente con permiso de contestar, sin repetidos, y anota la ronda', async () => {
        const { servicio, enviados, cambios } = armar({ checkins: [viejo] });
        expect(await servicio.enviarPendientes(LUNES_9)).toBe(2);
        // El lector no tiene permiso de enviar solicitudes: no se le pregunta.
        expect(enviados.map((e) => e.correo).sort()).toEqual(['jose@casa.pe', 'marta@synkro.pe']);
        expect(cambios).toEqual([{ lastRound: '2026-12-07' }]);
        expect(enviados[0].datos).toMatchObject({ heading: 'Check-in semanal', title: '¿Cómo va el lote 3?' });
    });

    it('si ya se mandó esa ronda, o si otro servidor la tomó primero, no se manda', async () => {
        expect(await armar({ checkins: [{ ...viejo, lastRound: '2026-12-07' }] }).servicio.enviarPendientes(LUNES_9)).toBe(0);
        expect(await armar({ checkins: [viejo], reclamar: false }).servicio.enviarPendientes(LUNES_9)).toBe(0);
    });

    it('antes de las 9:00 del lunes todavía es la ronda anterior: no se manda', async () => {
        expect(await armar({ checkins: [viejo] }).servicio.enviarPendientes(new Date('2026-12-07T08:30:00-05:00'))).toBe(0);
    });
});
