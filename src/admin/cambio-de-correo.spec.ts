import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AdminService } from './admin.service';

function armar(usuarios: any[]) {
    const guardados: any[] = [];
    const borrados: any[] = [];
    const userRepository: any = {
        findOne: jest.fn(async ({ where }: any) => usuarios.find(u => u.id === where.id) ?? null),
        save: jest.fn(async (u: any) => { guardados.push({ ...u }); return u; }),
        createQueryBuilder: () => {
            let params: any = {};
            const qb: any = { where: (_: string, p: any) => { params = p; return qb; }, getOne: async () => usuarios.find(u => u.email.toLowerCase() === params.nuevo && u.id !== params.id) ?? null };
            return qb;
        },
    };
    const dataSource: any = { getRepository: () => ({ delete: jest.fn(async (c: any) => { borrados.push(c); }) }) };
    const mail: any = { sendEmailChanged: jest.fn(async () => undefined) };
    const svc = new AdminService(userRepository, null as any, null as any, null as any, null as any, null as any, dataSource, null as any, undefined, mail);
    return { svc, guardados, borrados, mail };
}
const u = (id: string, email: string, role = 'user') => ({ id, email, role, name: 'Wilder', lastName: 'Salazar' });

describe('cambio de correo de una cuenta', () => {
    const anterior = process.env.ADMIN_EMAILS;
    afterEach(() => { if (anterior === undefined) delete process.env.ADMIN_EMAILS; else process.env.ADMIN_EMAILS = anterior; });

    it('cambia el correo (en minúsculas), cierra sus sesiones y avisa al anterior y al nuevo', async () => {
        const { svc, guardados, borrados, mail } = armar([u('yo', 'yo@x.com', 'admin'), u('w', 'srwilder99@gmail.com')]);
        const r = await svc.cambiarCorreo('w', '  RRivesiHome@Gmail.com ', 'yo');
        expect(guardados[0]).toMatchObject({ id: 'w', email: 'rrivesihome@gmail.com' });
        expect(borrados).toEqual([{ user: { id: 'w' } }]);
        expect(mail.sendEmailChanged).toHaveBeenCalledWith('srwilder99@gmail.com', expect.objectContaining({ esElNuevo: false, newEmail: 'rrivesihome@gmail.com' }));
        expect(mail.sendEmailChanged).toHaveBeenCalledWith('rrivesihome@gmail.com', expect.objectContaining({ esElNuevo: true, oldEmail: 'srwilder99@gmail.com' }));
        expect(r.message).toContain('se avisó a los dos correos');
    });

    it('no deja un correo que ya usa otra cuenta (sin distinguir mayúsculas)', async () => {
        const { svc, guardados } = armar([u('yo', 'yo@x.com', 'admin'), u('w', 'w@x.com'), u('otra', 'Ocupado@x.com')]);
        await expect(svc.cambiarCorreo('w', 'ocupado@x.com', 'yo')).rejects.toBeInstanceOf(ConflictException);
        expect(guardados).toEqual([]);
    });

    it('no sobre uno mismo, ni el mismo correo, ni una cuenta inexistente', async () => {
        const { svc } = armar([u('yo', 'yo@x.com', 'admin'), u('w', 'w@x.com')]);
        await expect(svc.cambiarCorreo('yo', 'otro@x.com', 'yo')).rejects.toBeInstanceOf(BadRequestException);
        await expect(svc.cambiarCorreo('w', 'W@x.com', 'yo')).rejects.toThrow('Ese ya es el correo');
        await expect(svc.cambiarCorreo('nadie', 'otro@x.com', 'yo')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('ni desde ni hacia un correo de ADMIN_EMAILS', async () => {
        process.env.ADMIN_EMAILS = 'jefe@x.com';
        const { svc, guardados } = armar([u('yo', 'yo@x.com', 'admin'), u('j', 'jefe@x.com', 'admin'), u('w', 'w@x.com')]);
        await expect(svc.cambiarCorreo('j', 'nuevo@x.com', 'yo')).rejects.toThrow('ADMIN_EMAILS');
        await expect(svc.cambiarCorreo('w', 'JEFE@x.com', 'yo')).rejects.toThrow('ADMIN_EMAILS');
        expect(guardados).toEqual([]);
    });

    it('si el correo de aviso falla, el cambio ya está hecho y lo dice', async () => {
        const { svc, guardados, mail } = armar([u('yo', 'yo@x.com', 'admin'), u('w', 'w@x.com')]);
        mail.sendEmailChanged.mockRejectedValue(new Error('sin correo'));
        const r = await svc.cambiarCorreo('w', 'nuevo@x.com', 'yo');
        expect(guardados[0]).toMatchObject({ email: 'nuevo@x.com' });
        expect(r.message).toContain('no se pudo enviar el aviso');
    });
});
