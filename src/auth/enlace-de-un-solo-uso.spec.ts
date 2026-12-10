import { BadRequestException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { UserService } from '../users/user.service';

/** Los enlaces de recuperación sirven una sola vez y se anulan con cualquier cambio de contraseña. */
describe('enlace de recuperación de un solo uso', () => {
  function montar(opciones: { fallaAlGuardar?: boolean } = {}) {
    const enlace = { id: 'r1', token: 'abc', isUsed: false, user: { id: 'u1' } };
    const resets = {
      findOne: jest.fn(async ({ where }: any) => (where.token === enlace.token && !enlace.isUsed ? { ...enlace } : null)),
      update: jest.fn(async (criterio: any, cambio: any) => {
        if (criterio.isUsed !== undefined && criterio.isUsed !== enlace.isUsed) return { affected: 0 };
        Object.assign(enlace, cambio);
        return { affected: 1 };
      }),
    };
    const usuarios = {
      updatePassword: jest.fn(async () => {
        if (opciones.fallaAlGuardar) throw new Error('sin conexión');
      }),
    };
    const sesiones = {
      createQueryBuilder: () => {
        const qb: any = { update: () => qb, set: () => qb, where: () => qb, execute: async () => ({}) };
        return qb;
      },
    };
    const servicio = new AuthService(usuarios as any, {} as any, {} as any, {} as any, {} as any, sesiones as any, resets as any, {} as any);
    return { servicio, enlace, usuarios };
  }

  it('revisar el enlace no lo gasta', async () => {
    const { servicio, enlace } = montar();
    await expect(servicio.checkResetToken('abc')).resolves.toEqual({ valid: true });
    await expect(servicio.checkResetToken('abc')).resolves.toEqual({ valid: true });
    expect(enlace.isUsed).toBe(false);
    await expect(servicio.checkResetToken('otro')).resolves.toEqual({ valid: false });
    await expect(servicio.checkResetToken('')).resolves.toEqual({ valid: false });
  });

  it('después de guardar, el enlace ya no sirve', async () => {
    const { servicio, usuarios } = montar();
    await servicio.resetPassword('abc', 'clave-de-prueba-1');
    await expect(servicio.checkResetToken('abc')).resolves.toEqual({ valid: false });
    await expect(servicio.resetPassword('abc', 'clave-de-prueba-2')).rejects.toThrow(BadRequestException);
    expect(usuarios.updatePassword).toHaveBeenCalledTimes(1);
  });

  it('de dos envíos a la vez solo uno cambia la contraseña', async () => {
    const { servicio, usuarios } = montar();
    const resultados = await Promise.allSettled([
      servicio.resetPassword('abc', 'clave-de-prueba-1'),
      servicio.resetPassword('abc', 'clave-de-prueba-2'),
    ]);
    expect(resultados.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(usuarios.updatePassword).toHaveBeenCalledTimes(1);
  });

  it('si no se pudo guardar, el enlace sigue sirviendo', async () => {
    const { servicio, enlace } = montar({ fallaAlGuardar: true });
    await expect(servicio.resetPassword('abc', 'clave-de-prueba-1')).rejects.toThrow('sin conexión');
    expect(enlace.isUsed).toBe(false);
  });

  it('cambiar la contraseña por cualquier vía anula los enlaces pendientes', async () => {
    const llamadas: any[] = [];
    const qb: any = {
      update: () => qb,
      set: (v: any) => (llamadas.push(v), qb),
      where: (_: string, p: any) => (llamadas.push(p), qb),
      execute: async () => ({}),
    };
    const repo = {
      findOne: async () => ({ id: 'u1', password: 'x' }),
      save: async (u: any) => u,
      manager: { createQueryBuilder: () => qb },
    };
    await new UserService(repo as any).updatePassword('u1', 'hash');
    expect(llamadas).toEqual([{ isUsed: true }, { userId: 'u1', isUsed: false }]);
  });
});
