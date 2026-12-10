import { EntityManager } from 'typeorm';
import { PasswordReset } from './entities/password-reset.entity';

/**
 * Deja sin efecto los enlaces de recuperación que sigan pendientes. Se llama con cualquier cambio de contraseña
 * (desde el enlace, desde el perfil o por el administrador): quien aún tenga un enlace antiguo no puede usarlo.
 */
export async function anularEnlacesDeContrasena(manager: EntityManager, userId: string): Promise<void> {
  await manager
    .createQueryBuilder()
    .update(PasswordReset)
    .set({ isUsed: true })
    .where('userId = :userId AND isUsed = :isUsed', { userId, isUsed: false })
    .execute();
}
