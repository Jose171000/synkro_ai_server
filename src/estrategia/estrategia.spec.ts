import 'reflect-metadata';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { UserRole } from '../users/user-role';
import { EstrategiaService, hoyEnLima, resumenDeTareas, SIN_GESTION, SOLO_AGENCIA, NO_APRUEBA } from './estrategia.service';

/**
 * Lo que se protege: solo la agencia crea o cambia pendientes (el dueño de la tienda tampoco), el cliente no ve notas internas ni lo
 * oculto, y una entrega solo se revisa una vez y con comentario al pedir cambios.
 */

const TIENDA = '11111111-1111-1111-1111-111111111111';
const SIN = '22222222-2222-2222-2222-222222222222';
const T1 = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const T2 = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

function construir() {
    const base = (id: string, extra: any) => ({
        id, storeId: TIENDA, title: 'Algo', description: null, internalNote: 'nota interna', status: 'por_hacer', side: 'synkro', assignee: null,
        executor: 'persona', origin: 'manual', dueDate: null, visibleToClient: true, needsConfirmation: false, reviewComment: null, ...extra,
    });
    const filas: any[] = [base(T1, { status: 'revision_cliente' }), base(T2, { visibleToClient: false, title: 'Oculta' })];
    const tareas = {
        find: jest.fn(async ({ where }: any) => filas.filter((t) => t.storeId === where.store.id && (where.visibleToClient === undefined || t.visibleToClient === where.visibleToClient))),
        findOne: jest.fn(async ({ where }: any) => filas.find((t) => t.id === where.id && t.storeId === where.store.id) ?? null),
        create: jest.fn((d: any) => ({ ...d, storeId: d.store.id })),
        save: jest.fn(async (t: any) => { if (!t.id) { t.id = 'cccccccc-cccc-cccc-cccc-cccccccccccc'; filas.push(t); } return t; }),
        update: jest.fn(async (where: any, cambios: any) => {
            const t = filas.find((x) => x.id === where.id && x.status === where.status);
            if (t) Object.assign(t, cambios);
            return { affected: t ? 1 : 0 };
        }),
        delete: jest.fn(),
    };
    const usuarios: Record<string, any> = {
        jefe: { id: 'jefe', role: UserRole.ADMIN, name: 'Jefa', lastName: '' },
        marta: { id: 'marta', role: UserRole.USER, name: 'Marta', lastName: 'R' },
        dueno: { id: 'dueno', role: UserRole.USER, name: 'Dueño', lastName: '' },
    };
    const stores = { findOne: jest.fn(async ({ where }: any) => ({ id: where.id, managed: where.id === TIENDA })), find: jest.fn(async () => []) };
    const asignaciones = {
        exist: jest.fn(async ({ where }: any) => where.user.id === 'marta' && where.store.id === TIENDA),
        find: jest.fn(async ({ where }: any) => (where.store?.id === TIENDA ? [{ user: usuarios.marta, principal: true }] : [])),
    };
    const miembros = {
        // El superadmin también es miembro de alguna tienda que creó: no cuenta como cliente.
        find: jest.fn(async () => [{ user: { ...usuarios.dueno, email: 'dueno@x.test' }, role: 'owner', customRole: null }, { user: usuarios.jefe, role: 'owner', customRole: null }]),
        findOne: jest.fn(async ({ where }: any) => (where.user.id === 'dueno' ? { role: 'owner' } : null)),
    };
    const users = { findOne: jest.fn(async ({ where }: any) => usuarios[where.id] ?? null) };
    const service = new EstrategiaService(tareas as any, stores as any, asignaciones as any, miembros as any, users as any, { findOne: jest.fn(async () => null) } as any);
    return { service, filas, tareas, stores };
}

describe('quién escribe los pendientes', () => {
    it('el dueño de la tienda no crea, cambia ni borra: es solo de la agencia', async () => {
        const { service } = construir();
        await expect(service.crear('dueno', TIENDA, { title: 'Hola' })).rejects.toThrow(SOLO_AGENCIA);
        await expect(service.actualizar('dueno', TIENDA, T1, { status: 'listo' })).rejects.toThrow(SOLO_AGENCIA);
        await expect(service.eliminar('dueno', TIENDA, T1)).rejects.toThrow(SOLO_AGENCIA);
    });

    it('el superadmin y el responsable sí; lo del equipo cae por defecto en el responsable principal', async () => {
        const { service, filas } = construir();
        await service.crear('jefe', TIENDA, { title: 'Publicar productos' });
        expect(filas[filas.length - 1].assignee).toEqual({ id: 'marta' });
        await expect(service.actualizar('marta', TIENDA, T2, { status: 'en_curso' })).resolves.toMatchObject({ status: 'en_curso' });
    });

    it('lo del cliente no se asigna solo, y no se puede asignar a alguien ajeno a la tienda', async () => {
        const { service, filas } = construir();
        await service.crear('marta', TIENDA, { title: 'Enviar fotos', side: 'cliente' });
        expect(filas[filas.length - 1].assignee).toBeNull();
        await expect(service.crear('marta', TIENDA, { title: 'Otra', assigneeId: 'dueno' })).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.crear('marta', TIENDA, { title: 'Otra', side: 'cliente', assigneeId: 'marta' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('en una tienda de solo sincronización no hay pendientes, ni para el superadmin', async () => {
        const { service } = construir();
        await expect(service.tablero('jefe', SIN)).rejects.toThrow(SIN_GESTION);
        await expect(service.crear('jefe', SIN, { title: 'Hola' })).rejects.toThrow(SIN_GESTION);
    });
});

describe('tareas que crea el cliente', () => {
    const PEDIR = ['solicitudes.crear'];

    it('con permiso de enviar solicitudes crea una tarea para su equipo o para Synkro, y se ignora lo que es de la agencia', async () => {
        const { service, filas } = construir();
        await service.crear('dueno', TIENDA, { title: 'Subir fotos', side: 'cliente', assigneeId: 'dueno', internalNote: 'secreta', visibleToClient: false, status: 'listo', projectId: 'x' } as any, PEDIR);
        const propia = filas[filas.length - 1];
        expect(propia).toMatchObject({ side: 'cliente', assignee: { id: 'dueno' }, origin: 'cliente', status: 'por_hacer', visibleToClient: true, createdById: 'dueno', project: null });
        expect(propia.internalNote).toBeUndefined();
        // A Synkro: siempre al responsable principal, aunque el cliente nombre a otra persona (o a sí mismo).
        await service.crear('dueno', TIENDA, { title: 'Pedido a Synkro', side: 'synkro', assigneeId: 'dueno' } as any, PEDIR);
        expect(filas[filas.length - 1]).toMatchObject({ side: 'synkro', assignee: { id: 'marta' } });
    });

    it('sin el permiso, o asignando a alguien ajeno a su equipo, no crea', async () => {
        const { service } = construir();
        await expect(service.crear('dueno', TIENDA, { title: 'Hola' }, [])).rejects.toThrow(SOLO_AGENCIA);
        await expect(service.crear('dueno', TIENDA, { title: 'Hola', side: 'cliente', assigneeId: 'marta' } as any, PEDIR)).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.crear('dueno', SIN, { title: 'Hola' }, PEDIR)).rejects.toThrow(SIN_GESTION);
    });

    it('edita y borra lo que creó, mueve lo que le toca a su lado y no toca lo que está en revisión', async () => {
        const { service, filas } = construir();
        filas.push({ ...filas[0], id: 'dddddddd-dddd-dddd-dddd-dddddddddddd', status: 'por_hacer', side: 'cliente', createdById: 'marta', title: 'Enviar fotos', visibleToClient: true });
        filas.push({ ...filas[0], id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', status: 'por_hacer', side: 'cliente', createdById: 'dueno', title: 'Suya', visibleToClient: true });
        filas.push({ ...filas[0], id: 'ffffffff-ffff-ffff-ffff-ffffffffffff', status: 'por_hacer', side: 'synkro', createdById: 'marta', title: 'De Synkro', visibleToClient: true });
        const DESYNKRO = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
        const DELADO = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
        const SUYA = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
        // Lo suyo: cambia el texto y lo mueve.
        await expect(service.actualizar('dueno', TIENDA, SUYA, { title: 'Suya cambiada', status: 'en_curso' }, PEDIR)).resolves.toMatchObject({ title: 'Suya cambiada', status: 'en_curso' });
        // Lo que le toca a su lado pero creó la agencia: solo lo mueve.
        await expect(service.actualizar('dueno', TIENDA, DELADO, { status: 'listo' }, PEDIR)).resolves.toMatchObject({ status: 'listo' });
        await expect(service.actualizar('dueno', TIENDA, DELADO, { title: 'Otro título' }, PEDIR)).rejects.toThrow(SOLO_AGENCIA);
        // Lo del equipo de Synkro que no creó, no.
        await expect(service.actualizar('dueno', TIENDA, DESYNKRO, { status: 'listo' }, PEDIR)).rejects.toThrow(SOLO_AGENCIA);
        // Lo oculto ni lo ve.
        await expect(service.actualizar('dueno', TIENDA, T2, { status: 'listo' }, PEDIR)).rejects.toBeInstanceOf(NotFoundException);
        // Una entrega en revisión se aprueba, no se mueve; y nada se manda a revisión desde el cliente.
        await expect(service.actualizar('dueno', TIENDA, T1, { status: 'listo' }, PEDIR)).rejects.toThrow(SOLO_AGENCIA);
        filas.push({ ...filas[0], id: 'abababab-abab-abab-abab-abababababab', status: 'revision_cliente', side: 'cliente', createdById: 'dueno', visibleToClient: true });
        await expect(service.actualizar('dueno', TIENDA, 'abababab-abab-abab-abab-abababababab', { status: 'listo' }, PEDIR)).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.actualizar('dueno', TIENDA, SUYA, { status: 'revision_cliente' }, PEDIR)).rejects.toThrow(SOLO_AGENCIA);
        // Borrar: solo lo que creó.
        await expect(service.eliminar('dueno', TIENDA, DELADO, PEDIR)).rejects.toThrow(SOLO_AGENCIA);
        await expect(service.eliminar('dueno', TIENDA, SUYA, [])).rejects.toThrow(SOLO_AGENCIA);
        await expect(service.eliminar('dueno', TIENDA, SUYA, PEDIR)).resolves.toEqual({ removed: true });
    });
});

describe('aviso de una entrega por aprobar', () => {
    const esperar = () => new Promise((r) => setImmediate(r));

    it('al dejarla en revisión le llega un correo a quien del cliente puede aprobar, no al equipo', async () => {
        const { service } = construir();
        const mail = { sendAvisoDeEstrategia: jest.fn(async () => undefined) };
        (service as any).mail = mail;
        await service.actualizar('marta', TIENDA, T2, { status: 'revision_cliente' });
        await esperar();
        expect(mail.sendAvisoDeEstrategia).toHaveBeenCalledTimes(1);
        expect(mail.sendAvisoDeEstrategia).toHaveBeenCalledWith('dueno@x.test', expect.objectContaining({ heading: 'Por aprobar', subject: expect.stringContaining('Espera tu aprobación') }));
    });

    it('no avisa si ya estaba en revisión ni al moverla a otro estado', async () => {
        const { service } = construir();
        const mail = { sendAvisoDeEstrategia: jest.fn(async () => undefined) };
        (service as any).mail = mail;
        await service.actualizar('marta', TIENDA, T1, { description: 'Ya estaba esperando', status: 'revision_cliente' });
        await service.actualizar('marta', TIENDA, T2, { status: 'en_curso' });
        await esperar();
        expect(mail.sendAvisoDeEstrategia).not.toHaveBeenCalled();
    });

    it('un correo que falla no deshace el cambio', async () => {
        const { service } = construir();
        (service as any).mail = { sendAvisoDeEstrategia: jest.fn(async () => { throw new Error('sin correo'); }) };
        await expect(service.actualizar('marta', TIENDA, T2, { status: 'revision_cliente' })).resolves.toMatchObject({ status: 'revision_cliente' });
        await esperar();
    });
});

describe('qué ve el cliente', () => {
    it('no ve lo oculto, las notas internas ni la lista de personas', async () => {
        const { service } = construir();
        const vista: any = await service.tablero('dueno', TIENDA);
        expect(vista.agencia).toBe(false);
        expect(vista.tareas.map((t: any) => t.id)).toEqual([T1]);
        expect(JSON.stringify(vista)).not.toMatch(/nota interna|Oculta|personas|visibleToClient/);
    });

    it('la agencia lo ve todo', async () => {
        const { service } = construir();
        const vista: any = await service.tablero('marta', TIENDA);
        expect(vista.tareas).toHaveLength(2);
        expect(vista.tareas[0].internalNote).toBe('nota interna');
        expect(vista.personas.cliente).toEqual([{ id: 'dueno', name: 'Dueño', email: 'dueno@x.test', rol: 'Dueño', aprueba: true }]);
    });
});

describe('revisión de una entrega', () => {
    it('un superadmin que no es del cliente ni está a cargo no aprueba, tampoco moviéndola a «Listo»', async () => {
        const { service, filas } = construir();
        await expect(service.revisar('jefe', TIENDA, T1, true)).rejects.toThrow(NO_APRUEBA);
        await expect(service.actualizar('jefe', TIENDA, T1, { status: 'listo' })).rejects.toThrow(NO_APRUEBA);
        expect(filas[0].status).toBe('revision_cliente');
        expect(await service.tablero('jefe', TIENDA)).toMatchObject({ revisa: false });
        expect(await service.tablero('dueno', TIENDA)).toMatchObject({ revisa: true });
    });

    it('el responsable sí aprueba, con el botón o moviéndola, y queda registrado quién', async () => {
        const conBoton = construir();
        await expect(conBoton.service.revisar('marta', TIENDA, T1, true)).resolves.toMatchObject({ status: 'listo' });
        expect(conBoton.filas[0].reviewedById).toBe('marta');
        const movida = construir();
        await movida.service.actualizar('marta', TIENDA, T1, { status: 'listo' });
        expect(movida.filas[0]).toMatchObject({ status: 'listo', reviewedById: 'marta' });
    });

    it('pedir cambios exige un comentario y la devuelve a en curso', async () => {
        const { service } = construir();
        await expect(service.revisar('dueno', TIENDA, T1, false, '  ')).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.revisar('dueno', TIENDA, T1, false, 'Faltan fotos')).resolves.toMatchObject({ status: 'en_curso', reviewComment: 'Faltan fotos' });
    });

    it('aprobar la deja lista, registra quién, y no se revisa dos veces', async () => {
        const { service, filas } = construir();
        const r: any = await service.revisar('dueno', TIENDA, T1, true);
        expect(r.status).toBe('listo');
        expect(r.internalNote).toBeUndefined();
        expect(filas[0].reviewedById).toBe('dueno');
        await expect(service.revisar('dueno', TIENDA, T1, true)).rejects.toThrow(/ya no está esperando/);
    });

    it('el cliente no puede revisar lo que no ve', async () => {
        const { service } = construir();
        await expect(service.revisar('dueno', TIENDA, T2, true)).rejects.toBeInstanceOf(NotFoundException);
    });
});

describe('cifras', () => {
    it('avance, vencidas (con la fecha de Lima) y por confirmar', () => {
        const r = resumenDeTareas([
            { status: 'listo', dueDate: '2026-01-01', needsConfirmation: true },
            { status: 'en_curso', dueDate: '2026-11-28', needsConfirmation: false },
            { status: 'por_hacer', dueDate: '2026-11-29', needsConfirmation: true },
        ] as any, '2026-11-29');
        expect(r).toMatchObject({ total: 3, avance: 33, vencidas: 1, porConfirmar: 1 });
        expect(resumenDeTareas([]).avance).toBeNull();
        expect(hoyEnLima(new Date('2026-11-30T03:00:00Z'))).toBe('2026-11-29');
    });

    it('el portafolio de quien no es de la agencia está vacío', async () => {
        const { service, stores } = construir();
        expect(await service.portafolio('dueno')).toEqual([]);
        expect(stores.find).not.toHaveBeenCalled();
    });
});
