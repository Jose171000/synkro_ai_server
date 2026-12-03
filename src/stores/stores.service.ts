import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { LimpiezaDeFotos, fotosBorrables } from '../upload/limpieza-de-fotos';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'crypto';
import { IsNull, MoreThan, Repository } from 'typeorm';
import { MailService } from '../mail/mail.service';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../users/user-role';
import { ListingLink } from '../sync/entities/listing-link.entity';
import { Store } from './entities/store.entity';
import { StoreInvitation } from './entities/store-invitation.entity';
import { STORE_ROLE_RANK, StoreMember, StoreRole } from './entities/store-member.entity';
import { eliminarTienda, ResumenDeBorrado } from './store-removal';
import { borrarDatosSueltosDeTienda, permitirCrearTienda, personasSinOtraTienda } from './limpieza-de-cuenta';
import { traspasarTienda, ResumenDeTraspaso } from './store-transfer';
import { StoreManagementLog } from './entities/store-management-log.entity';
import { NOMBRE_DE_ROL_DE_FABRICA, NOMBRE_DEL_RESPONSABLE, Permiso, PERMISOS, PERMISOS_DEL_RESPONSABLE, permisosDeRol, permisosEfectivos } from './permissions';
import { StoreCustomRole } from './entities/store-custom-role.entity';
import { StoreAssignment } from './entities/store-assignment.entity';

/** Las invitaciones caducan: un enlace olvidado en un correo no debe valer para siempre. */
const INVITATION_DAYS = 7;

export const NO_STORE_ACCESS = 'No tienes acceso a esta tienda.';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Acceso de un usuario a una tienda ya comprobado. */
export interface StoreAccess {
    storeId: string;
    role: StoreRole;
    /** Lo que esta persona puede hacer en la tienda: los permisos de su rol de fábrica o de su rol personalizado. */
    permissions: Permiso[];
    /** Nombre del rol que muestra la app: «Editor», «Lector», «Dueño» o el del rol personalizado. */
    roleName: string;
    customRoleId: string | null;
}

/** A qué rol pasa una persona: uno de fábrica (que no sea el de dueño) o un rol personalizado de la tienda. */
export type AsignacionDeRol = Exclude<StoreRole, 'owner'> | { customRoleId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SIN_PERMISO = 'Tu rol en esta tienda no permite esta acción.';

@Injectable()
export class StoresService {
    constructor(
        @InjectRepository(Store) private readonly stores: Repository<Store>,
        @InjectRepository(StoreMember) private readonly members: Repository<StoreMember>,
        @InjectRepository(StoreInvitation) private readonly invitations: Repository<StoreInvitation>,
        @InjectRepository(User) private readonly users: Repository<User>,
        @InjectRepository(ListingLink) private readonly links: Repository<ListingLink>,
        private readonly mail: MailService,
        @InjectRepository(StoreCustomRole) private readonly customRoles: Repository<StoreCustomRole>,
        @Optional() private readonly limpiezaDeFotos?: LimpiezaDeFotos,
        // Sin este repositorio nadie entra como responsable: ante la duda, sin acceso.
        @Optional() @InjectRepository(StoreAssignment) private readonly asignaciones?: Repository<StoreAssignment>,
    ) { }

    // ── Acceso ───────────────────────────────────────────────────

    /**
     * Comprueba que el usuario pertenece a la tienda y devuelve su rol, o
     * lanza «No tienes acceso». Es la ÚNICA puerta: todo lo que dependa de una
     * tienda debe pasar por aquí.
     *
     * El administrador de la agencia entra a cualquier tienda como dueño. El responsable de la agencia entra a las tiendas
     * gestionadas que tiene a cargo con sus propios permisos, sin ser miembro ni dueño.
     */
    async requireAccess(userId: string, storeId: string, minimum: StoreRole = 'viewer'): Promise<StoreAccess> {
        if (!/^[0-9a-f-]{36}$/i.test(storeId ?? '')) throw new ForbiddenException(NO_STORE_ACCESS);

        const user = await this.users.findOne({ where: { id: userId }, select: { id: true, role: true } });
        if (!user) throw new ForbiddenException(NO_STORE_ACCESS);

        let role: StoreRole | null = null;
        let customRole: StoreCustomRole | null = null;
        if (user.role === UserRole.ADMIN) {
            const exists = await this.stores.exist({ where: { id: storeId } });
            if (exists) role = 'owner';
        } else {
            const member = await this.members.findOne({ where: { store: { id: storeId }, user: { id: userId } }, relations: { customRole: true } });
            role = member?.role ?? null;
            customRole = member?.customRole ?? null;
        }

        const aCargo = user.role !== UserRole.ADMIN && role !== 'owner' && !!(await this.asignaciones?.exist({
            where: { store: { id: storeId, managed: true }, user: { id: userId } },
        }));
        // Quien está a cargo sin ser miembro queda con el rol de fábrica de menos poder: sus permisos van aparte.
        const esMiembro = !!role;
        if (aCargo && !role) role = 'viewer';

        // Misma respuesta si la tienda no existe o si no es suya: no se revela cuál.
        if (!role) throw new ForbiddenException(NO_STORE_ACCESS);
        if (STORE_ROLE_RANK[role] < STORE_ROLE_RANK[minimum]) {
            throw new ForbiddenException(SIN_PERMISO);
        }
        const propios = esMiembro ? permisosEfectivos(role, customRole) : [];
        const permissions = aCargo ? PERMISOS.filter((p) => propios.includes(p) || PERMISOS_DEL_RESPONSABLE.includes(p)) : propios;
        const roleName = aCargo && !esMiembro ? NOMBRE_DEL_RESPONSABLE : customRole?.name ?? NOMBRE_DE_ROL_DE_FABRICA[role];
        return { storeId, role, permissions, roleName, customRoleId: customRole?.id ?? null };
    }

    /** Como `requireAccess`, pero exige además un permiso concreto. */
    async requirePermission(userId: string, storeId: string, permiso: Permiso): Promise<StoreAccess> {
        const acceso = await this.requireAccess(userId, storeId, 'viewer');
        if (!acceso.permissions.includes(permiso)) throw new ForbiddenException(SIN_PERMISO);
        return acceso;
    }

    // ── Tiendas ──────────────────────────────────────────────────

    /**
     * Solo quien se registró por su cuenta puede crear tiendas. Las cuentas
     * nacidas de una invitación entran a las tiendas de otros pero no tienen
     * un espacio propio. El administrador de la agencia puede siempre.
     */
    /**
     * Crear tiendas es cosa de los superadmins. Quien se registró por su cuenta y
     * fue aprobado recibe UNA al aprobarse; si por algo no la tiene, puede crear
     * esa primera, pero ninguna más. Las cuentas por invitación nunca crean.
     */
    async canCreateStores(userId: string): Promise<boolean> {
        const user = await this.users.findOne({
            where: { id: userId },
            select: { id: true, role: true, createdFromInvitation: true, approvalStatus: true },
        });
        if (!user) return false;
        if (user.role === UserRole.ADMIN) return true;
        if (user.createdFromInvitation || user.approvalStatus !== 'approved') return false;
        return !(await this.stores.exist({ where: { owner: { id: userId } } }));
    }

    /**
     * Marca la cuenta como «nacida de una invitación» si, al registrarse, su
     * correo tiene una invitación vigente. Se llama justo después de crear la cuenta.
     */
    async flagIfInvited(userId: string, email: string): Promise<boolean> {
        const pendiente = await this.invitations.exist({
            where: { email: (email ?? '').trim().toLowerCase(), acceptedAt: IsNull(), expiresAt: MoreThan(new Date()) },
        });
        if (pendiente) await this.users.update({ id: userId }, { createdFromInvitation: true });
        return pendiente;
    }

    /**
     * Crea una tienda. Un superadmin puede crearla a nombre de un cliente (`ownerId`);
     * el resto solo la primera suya, si todavía no tiene ninguna.
     */
    async create(userId: string, name: string, ownerId?: string) {
        const quien = await this.users.findOne({ where: { id: userId }, select: { id: true, role: true, createdFromInvitation: true } });
        if (ownerId && ownerId !== userId) {
            if (quien?.role !== UserRole.ADMIN) throw new ForbiddenException('Solo un superadmin puede crear una tienda para otra cuenta.');
            if (!(await this.users.exist({ where: { id: ownerId } }))) throw new NotFoundException('La cuenta dueña no existe.');
            return this.createUnchecked(ownerId, name);
        }
        if (!(await this.canCreateStores(userId))) {
            throw new ForbiddenException(
                quien?.createdFromInvitation
                    ? 'Tu cuenta se creó por invitación, así que no puede crear tiendas propias. Pídele al dueño de tu tienda lo que necesites.'
                    : 'Solo los superadmins pueden crear tiendas. Escríbenos y la creamos por ti.',
            );
        }
        return this.createUnchecked(userId, name);
    }

    /** Crea la tienda de un cliente (al aprobarlo o al crearle la cuenta): sin comprobar permisos, quien llama ya los tiene. */
    async createForOwner(ownerId: string, name: string) {
        return this.createUnchecked(ownerId, name);
    }

    /**
     * Elimina una tienda con todo lo suyo (ventas, productos, canales, miembros).
     * Solo un superadmin; la ruta que llama lo exige.
     */
    async removeStoreAsAdmin(storeId: string): Promise<{ message: string; resumen: ResumenDeBorrado }> {
        const tienda = await this.stores.findOne({ where: { id: storeId } });
        if (!tienda) throw new NotFoundException('Tienda no encontrada');
        // Las fotos de sus productos se borran de Cloudinary después, salvo las de productos que siguen en algún canal.
        const fotos = this.limpiezaDeFotos ? await fotosBorrables(this.stores.manager, [{ columna: 'storeId', valor: storeId }]).catch(() => [] as string[]) : [];
        // Las personas no se eliminan: quien se quede sin ninguna tienda podrá crear la suya al entrar.
        const resumen = await this.stores.manager.transaction(async (manager) => {
            const sinTienda = await personasSinOtraTienda(manager, [storeId]);
            await borrarDatosSueltosDeTienda(manager, storeId);
            const hecho = await eliminarTienda(manager, storeId);
            await permitirCrearTienda(manager, sinTienda.map((p) => p.id));
            return hecho;
        });
        if (fotos.length) void this.limpiezaDeFotos!.borrar(fotos).catch(() => undefined);
        return {
            message: `Tienda «${tienda.name}» eliminada: ${resumen.productos} productos, ${resumen.pedidos} ventas y ${resumen.canales} canales.`,
            resumen,
        };
    }

    /**
     * Un superadmin pasa la tienda a otra persona de su equipo (lo normal: la creó él y el dueño real es el cliente).
     * El dueño anterior queda como Editor.
     */
    async hacerDueno(actorId: string, storeId: string, nuevoId: string): Promise<{ ownerId: string; resumen: ResumenDeTraspaso }> {
        const actor = await this.users.findOne({ where: { id: actorId }, select: { id: true, role: true } });
        if (actor?.role !== UserRole.ADMIN) throw new ForbiddenException('Solo un superadmin puede cambiar el dueño de una tienda.');

        const tienda = UUID.test(storeId ?? '') ? await this.stores.findOne({ where: { id: storeId }, relations: { owner: true } }) : null;
        if (!tienda) throw new NotFoundException('Tienda no encontrada.');
        const miembro = UUID.test(nuevoId ?? '') ? await this.members.findOne({ where: { store: { id: storeId }, user: { id: nuevoId } } }) : null;
        if (!miembro) throw new NotFoundException('Esa persona no es miembro de la tienda. Invítala primero.');
        const anterior = tienda.owner.id;
        if (anterior === nuevoId) throw new BadRequestException('Esa persona ya es la dueña de la tienda.');

        const resumen = await this.stores.manager.transaction(async (manager) => {
            const hecho = await traspasarTienda(manager, storeId, anterior, nuevoId);
            await manager.insert(StoreManagementLog, { store: { id: storeId }, actorId, action: 'cambiar_dueno', targetUserId: nuevoId });
            return hecho;
        });
        return { ownerId: nuevoId, resumen };
    }

    private async createUnchecked(userId: string, name: string) {
        const clean = (name ?? '').trim();
        if (clean.length < 2) throw new BadRequestException('Ponle un nombre a la tienda (mínimo 2 caracteres).');

        const store = await this.stores.save(this.stores.create({ name: clean.slice(0, 120), owner: { id: userId } as User }));
        await this.members.save(this.members.create({ store, user: { id: userId } as User, role: 'owner' }));
        return { id: store.id, name: store.name, role: 'owner' as StoreRole };
    }

    /**
     * Quien se registró por su cuenta y todavía no tiene ninguna tienda recibe
     * la suya (con el nombre de su empresa, o el suyo). Las cuentas por
     * invitación no reciben una: entran a las de otros.
     */
    async ensureDefaultStore(userId: string): Promise<void> {
        const user = await this.users.findOne({
            where: { id: userId },
            select: { id: true, name: true, lastName: true, nameCompany: true, createdFromInvitation: true, role: true },
        });
        if (!user || user.createdFromInvitation) return;
        // Los clientes reciben su tienda al aprobarse su cuenta (o cuando un superadmin se la crea): si un
        // superadmin la elimina, no debe reaparecer sola. Solo los superadmins tienen una tienda de arranque.
        if (user.role !== UserRole.ADMIN) return;
        if (await this.members.exist({ where: { user: { id: userId } } })) return;

        const nombre = (user.nameCompany || `${user.name ?? ''} ${user.lastName ?? ''}`).trim() || 'Mi tienda';
        await this.createUnchecked(userId, nombre);
    }

    /** La tienda que se usa cuando una petición no dice cuál: la más antigua de las suyas. */
    async defaultStoreId(userId: string): Promise<string | null> {
        const own = await this.members.findOne({
            where: { user: { id: userId }, role: 'owner' },
            relations: { store: true },
            order: { createdAt: 'ASC' },
        });
        if (own) return own.store.id;
        const any = await this.members.findOne({
            where: { user: { id: userId } },
            relations: { store: true },
            order: { createdAt: 'ASC' },
        });
        if (any) return any.store.id;
        return (await this.tiendasACargo(userId))[0]?.store.id ?? null;
    }

    /** Las tiendas gestionadas que esta persona tiene a cargo. */
    private async tiendasACargo(userId: string): Promise<StoreAssignment[]> {
        return (await this.asignaciones?.find({
            where: { user: { id: userId }, store: { managed: true } },
            relations: { store: true },
            order: { createdAt: 'ASC' },
        })) ?? [];
    }

    /** Las tiendas a las que el usuario tiene acceso (el desplegable del selector). */
    async listMine(userId: string) {
        await this.ensureDefaultStore(userId);
        const rows = await this.members.find({
            where: { user: { id: userId } },
            relations: { store: true, customRole: true },
            order: { createdAt: 'ASC' },
        });
        const aCargo = await this.tiendasACargo(userId);
        // Un superadmin entra como dueño a cualquier tienda: la lista tiene que decir lo mismo que la puerta.
        const esAdmin = (rows.length > 0 || aCargo.length > 0)
            && (await this.users.findOne({ where: { id: userId }, select: { id: true, role: true } }))?.role === UserRole.ADMIN;
        const idsACargo = new Set(aCargo.map(a => a.store.id));
        const propias = rows.map(m => {
            const role: StoreRole = esAdmin ? 'owner' : m.role;
            const customRole = esAdmin ? null : m.customRole;
            const suyos = permisosEfectivos(role, customRole);
            const responsable = idsACargo.has(m.store.id);
            return {
                id: m.store.id,
                name: m.store.name,
                role,
                /** Lo que puede hacer en esa tienda: la app muestra u oculta botones con esto. */
                permissions: responsable && role !== 'owner' ? PERMISOS.filter(p => suyos.includes(p) || PERMISOS_DEL_RESPONSABLE.includes(p)) : suyos,
                roleName: customRole?.name ?? NOMBRE_DE_ROL_DE_FABRICA[role],
                customRoleId: customRole?.id ?? null,
                publicEnabled: m.store.publicEnabled,
                managed: !!m.store.managed,
                responsable,
            };
        });
        const miembroDe = new Set(propias.map(t => t.id));
        const asignadas = aCargo.filter(a => !miembroDe.has(a.store.id)).map(a => ({
            id: a.store.id,
            name: a.store.name,
            role: (esAdmin ? 'owner' : 'viewer') as StoreRole,
            permissions: esAdmin ? [...PERMISOS] : [...PERMISOS_DEL_RESPONSABLE],
            roleName: esAdmin ? NOMBRE_DE_ROL_DE_FABRICA.owner : NOMBRE_DEL_RESPONSABLE,
            customRoleId: null,
            publicEnabled: false,
            managed: true,
            responsable: true,
        }));
        return {
            stores: [...propias, ...asignadas],
            canCreateStores: await this.canCreateStores(userId),
        };
    }

    // ── Ajustes de la tienda ─────────────────────────────────────

    async getReviewMode(storeId: string): Promise<boolean> {
        const store = await this.stores.findOne({ where: { id: storeId }, select: { id: true, syncReviewMode: true } });
        // Ante la duda se revisa: es el lado seguro.
        return store?.syncReviewMode ?? true;
    }

    async setReviewMode(storeId: string, enabled: boolean) {
        await this.stores.update({ id: storeId }, { syncReviewMode: enabled });
        return { reviewMode: enabled };
    }

    async rename(userId: string, storeId: string, name: string) {
        await this.requireAccess(userId, storeId, 'owner');
        const clean = (name ?? '').trim();
        if (clean.length < 2) throw new BadRequestException('Ponle un nombre a la tienda (mínimo 2 caracteres).');
        await this.stores.update({ id: storeId }, { name: clean.slice(0, 120) });
        return { id: storeId, name: clean.slice(0, 120) };
    }

    // ── Miembros ─────────────────────────────────────────────────

    async listMembers(userId: string, storeId: string) {
        await this.requireAccess(userId, storeId, 'viewer');
        const rows = await this.members.find({ where: { store: { id: storeId } }, relations: { user: true, customRole: true }, order: { createdAt: 'ASC' } });
        return rows.map(m => ({
            userId: m.user.id,
            name: `${m.user.name} ${m.user.lastName}`.trim(),
            email: m.user.email,
            role: m.role,
            roleName: m.customRole?.name ?? NOMBRE_DE_ROL_DE_FABRICA[m.role],
            customRoleId: m.customRole?.id ?? null,
        }));
    }

    /** Resuelve a qué rol se asigna: uno de fábrica, o un rol personalizado que tiene que ser de esta misma tienda. */
    private async resolverAsignacion(storeId: string, asignacion: AsignacionDeRol): Promise<{ role: Exclude<StoreRole, 'owner'>; customRole: StoreCustomRole | null }> {
        if (typeof asignacion === 'string') return { role: asignacion, customRole: null };
        const id = asignacion?.customRoleId;
        const custom = UUID.test(id ?? '') ? await this.customRoles.findOne({ where: { id, store: { id: storeId } } }) : null;
        if (!custom) throw new BadRequestException('Ese rol no existe en esta tienda.');
        // Con rol personalizado la columna «role» queda en «viewer» (el de menos poder): los permisos reales son los del rol.
        return { role: 'viewer', customRole: custom };
    }

    async changeRole(userId: string, storeId: string, targetUserId: string, asignacion: AsignacionDeRol) {
        await this.requireAccess(userId, storeId, 'owner');
        const target = await this.members.findOne({ where: { store: { id: storeId }, user: { id: targetUserId } } });
        if (!target) throw new NotFoundException('Esa persona no es miembro de la tienda.');
        if (target.role === 'owner') throw new BadRequestException('El rol del dueño no se puede cambiar.');
        const { role, customRole } = await this.resolverAsignacion(storeId, asignacion);
        target.role = role;
        target.customRole = customRole;
        await this.members.save(target);
        return { userId: targetUserId, role, roleName: customRole?.name ?? NOMBRE_DE_ROL_DE_FABRICA[role], customRoleId: customRole?.id ?? null };
    }

    async removeMember(userId: string, storeId: string, targetUserId: string) {
        await this.requireAccess(userId, storeId, 'owner');
        const target = await this.members.findOne({ where: { store: { id: storeId }, user: { id: targetUserId } } });
        if (!target) throw new NotFoundException('Esa persona no es miembro de la tienda.');
        if (target.role === 'owner') throw new BadRequestException('El dueño no se puede quitar de su propia tienda.');
        await this.members.remove(target);
        return { removed: true };
    }

    // ── Invitaciones ─────────────────────────────────────────────

    async invite(userId: string, storeId: string, email: string, asignacion: AsignacionDeRol) {
        await this.requireAccess(userId, storeId, 'owner');
        const { role, customRole } = await this.resolverAsignacion(storeId, asignacion);
        const roleName = customRole?.name ?? NOMBRE_DE_ROL_DE_FABRICA[role];
        const clean = (email ?? '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) throw new BadRequestException('Escribe un correo válido.');

        const already = await this.members.findOne({ where: { store: { id: storeId }, user: { email: clean } } });
        if (already) throw new BadRequestException('Esa persona ya tiene acceso a la tienda.');

        // Una sola invitación vigente por correo y tienda: la nueva anula la anterior.
        await this.invitations.delete({ store: { id: storeId }, email: clean, acceptedAt: IsNull() });

        const token = randomBytes(32).toString('base64url');
        const expiresAt = new Date(Date.now() + INVITATION_DAYS * 24 * 3600 * 1000);
        await this.invitations.save(this.invitations.create({
            store: { id: storeId } as Store,
            email: clean,
            role,
            customRole,
            tokenHash: sha256(token),
            expiresAt,
            acceptedAt: null,
            invitedBy: { id: userId } as User,
        }));

        const [store, inviter] = await Promise.all([
            this.stores.findOne({ where: { id: storeId } }),
            this.users.findOne({ where: { id: userId }, select: { id: true, name: true, lastName: true } }),
        ]);
        // Si el correo falla, la invitación sigue existiendo; se avisa al dueño.
        let emailSent = true;
        try {
            await this.mail.sendStoreInvitation(clean, {
                storeName: store?.name ?? 'una tienda',
                inviterName: `${inviter?.name ?? ''} ${inviter?.lastName ?? ''}`.trim(),
                role,
                roleName: customRole ? roleName : undefined,
                token,
                days: INVITATION_DAYS,
            });
        } catch (error: any) {
            // Sin esto el motivo (remitente no validado, clave inválida…) no se vería en ningún sitio.
            const detalle = error?.response?.data ? JSON.stringify(error.response.data) : error?.message;
            console.warn(`[Stores] No se pudo enviar la invitación a ${clean}: ${detalle}`);
            emailSent = false;
        }
        // El código solo existe ahora (en la base se guarda su huella): se entrega aquí al dueño
        // para que pueda copiar el enlace aunque el correo no haya salido.
        const acceptUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/invitacion?token=${token}`;
        return { email: clean, role, roleName, customRoleId: customRole?.id ?? null, expiresAt, emailSent, acceptUrl };
    }

    async listInvitations(userId: string, storeId: string) {
        await this.requireAccess(userId, storeId, 'owner');
        const rows = await this.invitations.find({ where: { store: { id: storeId }, acceptedAt: IsNull() }, relations: { customRole: true }, order: { createdAt: 'DESC' } });
        return rows.map(i => ({
            id: i.id, email: i.email, role: i.role, roleName: i.customRole?.name ?? NOMBRE_DE_ROL_DE_FABRICA[i.role], customRoleId: i.customRole?.id ?? null,
            expiresAt: i.expiresAt, expired: i.expiresAt < new Date(),
        }));
    }

    async revokeInvitation(userId: string, storeId: string, invitationId: string) {
        await this.requireAccess(userId, storeId, 'owner');
        const result = await this.invitations.delete({ id: invitationId, store: { id: storeId } });
        if (!result.affected) throw new NotFoundException('Invitación no encontrada.');
        return { revoked: true };
    }

    /**
     * Acepta una invitación. Solo sirve para el correo al que se envió: si el
     * enlace se reenvía a otra persona, esa persona no entra.
     */
    /** La invitación vigente (sin aceptar y sin caducar) de ese código, o null. */
    private async invitacionVigente(token: string): Promise<StoreInvitation | null> {
        if (!token) return null;
        const invitation = await this.invitations.findOne({
            where: { tokenHash: sha256(token) },
            relations: { store: true, invitedBy: true, customRole: true },
        });
        if (!invitation || invitation.acceptedAt || invitation.expiresAt < new Date()) return null;
        return invitation;
    }

    /**
     * Lo que ve quien abre el enlace de invitación antes de tener cuenta: a qué tienda, con qué rol, quién lo invitó y con
     * qué correo debe registrarse. Quien tiene el código es quien recibió el correo, así que se le muestra su propio correo.
     */
    async describirInvitacion(token: string) {
        const invitation = await this.invitacionVigente(token);
        if (!invitation) throw new NotFoundException('La invitación no es válida o ya caducó. Pide una nueva al dueño de la tienda.');
        const quien = invitation.invitedBy;
        return {
            storeName: invitation.store.name,
            role: invitation.role,
            roleName: invitation.customRole?.name ?? NOMBRE_DE_ROL_DE_FABRICA[invitation.role],
            inviterName: [quien?.name, quien?.lastName].filter(Boolean).join(' ') || null,
            email: invitation.email,
            expiresAt: invitation.expiresAt,
        };
    }

    /**
     * Para el registro de una persona invitada: devuelve la invitación si el código es vigente y el correo es el invitado.
     * Es la única prueba que salta la aprobación manual de cuentas (el correo solo no basta).
     */
    async invitacionParaRegistro(token: string, email: string): Promise<StoreInvitation | null> {
        const invitation = await this.invitacionVigente(token);
        if (!invitation || invitation.email !== (email ?? '').trim().toLowerCase()) return null;
        return invitation;
    }

    async acceptInvitation(userId: string, token: string) {
        const invitation = await this.invitations.findOne({
            where: { tokenHash: sha256(token ?? '') },
            relations: { store: true, customRole: true },
        });
        const user = await this.users.findOne({ where: { id: userId }, select: { id: true, email: true } });

        if (!invitation || invitation.acceptedAt || invitation.expiresAt < new Date()) {
            throw new BadRequestException('La invitación no es válida o ya caducó. Pide una nueva al dueño de la tienda.');
        }
        if (!user || user.email.toLowerCase() !== invitation.email) {
            throw new ForbiddenException(`Esta invitación es para ${invitation.email}. Inicia sesión con ese correo.`);
        }

        // La transición «sin aceptar → aceptada» es atómica: dos clics no crean dos membresías.
        const claimed = await this.invitations.update({ id: invitation.id, acceptedAt: IsNull() }, { acceptedAt: new Date() });
        if (!claimed.affected) throw new BadRequestException('La invitación ya fue usada.');

        const exists = await this.members.exist({ where: { store: { id: invitation.store.id }, user: { id: userId } } });
        if (!exists) {
            await this.members.save(this.members.create({ store: invitation.store, user: { id: userId } as User, role: invitation.role, customRole: invitation.customRole ?? null }));
        }
        return { storeId: invitation.store.id, name: invitation.store.name, role: invitation.role, roleName: invitation.customRole?.name ?? NOMBRE_DE_ROL_DE_FABRICA[invitation.role] };
    }

    // ── Enlace público ───────────────────────────────────────────

    /** Activa o apaga el enlace público. El código se crea la primera vez que se activa. */
    async setPublicLink(userId: string, storeId: string, enabled: boolean, regenerate = false) {
        await this.requireAccess(userId, storeId, 'owner');
        const store = await this.stores.findOne({ where: { id: storeId } });
        if (!store) throw new NotFoundException('Tienda no encontrada.');

        if (enabled && (!store.publicToken || regenerate)) {
            store.publicToken = randomBytes(24).toString('base64url');
        }
        store.publicEnabled = enabled;
        await this.stores.save(store);

        return {
            publicEnabled: store.publicEnabled,
            url: store.publicEnabled && store.publicToken
                ? `${(process.env.FRONTEND_URL || '').split(',')[0].replace(/\/+$/, '')}/t/${store.publicToken}`
                : null,
        };
    }

    /**
     * Información general de una tienda, SIN iniciar sesión.
     *
     * Solo cifras agregadas: nada de precios, stock, pedidos ni clientes. Si el
     * enlace no existe o está apagado se responde igual (404), para que no se
     * pueda saber si un código perteneció a una tienda.
     *
     * Nota: mientras los datos sigan colgando del usuario y no de la tienda,
     * el resumen sale de las publicaciones del dueño.
     */
    async publicSummary(token: string) {
        if (!token || token.length < 20) throw new NotFoundException('Enlace no disponible.');
        const store = await this.stores.findOne({ where: { publicToken: token, publicEnabled: true }, relations: { owner: true } });
        if (!store) throw new NotFoundException('Enlace no disponible.');

        const links = await this.links.find({
            where: { product: { owner: { id: store.owner.id } } },
            select: { id: true, marketplace: true, syncStatus: true, qualityScore: true },
        });

        const porEstado: Record<string, number> = {};
        const canales = new Set<string>();
        let sumaNotas = 0;
        let conNota = 0;
        for (const l of links) {
            porEstado[l.syncStatus] = (porEstado[l.syncStatus] ?? 0) + 1;
            canales.add(l.marketplace);
            if (l.qualityScore != null) { sumaNotas += l.qualityScore; conNota++; }
        }

        return {
            name: store.name,
            channels: [...canales].sort(),
            publications: links.length,
            byStatus: porEstado,
            averageQuality: conNota ? Math.round(sumaNotas / conNota) : null,
        };
    }
}
