import { BadRequestException, Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import type Redis from 'ioredis';
import { Repository } from 'typeorm';
import { REDIS_CLIENT } from '../redis/redis.constants';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../users/user-role';
import { GoogleAccount } from './entities/google-account.entity';

export const PERMISOS_DE_GOOGLE = [
    'openid',
    'email',
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.freebusy',
    'https://www.googleapis.com/auth/meetings.space.settings',
    'https://www.googleapis.com/auth/meetings.space.readonly',
];
const CALENDARIO = 'https://www.googleapis.com/calendar/v3';
const MEET = 'https://meet.googleapis.com/v2';
export const SIN_GOOGLE = 'Las reservas todavía no están disponibles. Envíanos una solicitud y coordinamos la reunión.';
const ESTADO = 'google:oauth-state:';

/** La cuenta de Google de la agencia: conectarla y hablar con Calendar y Meet en su nombre. */
@Injectable()
export class GoogleService {
    private readonly logger = new Logger(GoogleService.name);
    private token: { valor: string; vence: number; cuenta: string } | null = null;

    constructor(
        @InjectRepository(GoogleAccount) private readonly cuentas: Repository<GoogleAccount>,
        @InjectRepository(User) private readonly users: Repository<User>,
        @Inject(REDIS_CLIENT) private readonly redis: Redis,
    ) { }

    configurado(): boolean {
        return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
    }

    /** La dirección registrada en Google Cloud: tiene que coincidir letra por letra. */
    redireccion(): string {
        const publica = process.env.PUBLIC_API_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : 'http://localhost:3001');
        return process.env.GOOGLE_REDIRECT_URI || `${publica.replace(/\/+$/, '')}/api/v1/google/callback`;
    }

    private cuenta() {
        return this.cuentas.find({ order: { connectedAt: 'DESC' }, take: 1 }).then((c) => c[0] ?? null);
    }

    async estado() {
        const cuenta = await this.cuenta();
        return {
            configured: this.configurado(),
            connected: !!cuenta?.refreshToken,
            email: cuenta?.email ?? null,
            connectedAt: cuenta?.connectedAt ?? null,
            redirectUri: this.redireccion(),
        };
    }

    async disponible(): Promise<boolean> {
        return this.configurado() && !!(await this.cuenta())?.refreshToken;
    }

    async urlDeConexion(userId: string): Promise<{ authUrl: string }> {
        if (!this.configurado()) throw new BadRequestException('Faltan GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET en el servidor.');
        const state = randomUUID();
        await this.redis.setex(ESTADO + state, 600, userId);
        const parametros = new URLSearchParams({
            client_id: process.env.GOOGLE_CLIENT_ID!,
            redirect_uri: this.redireccion(),
            response_type: 'code',
            scope: PERMISOS_DE_GOOGLE.join(' '),
            access_type: 'offline',
            prompt: 'consent',
            state,
        });
        return { authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${parametros}` };
    }

    private async pedirToken(datos: Record<string, string>): Promise<any> {
        const r = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET!, ...datos }),
        });
        const j: any = await r.json().catch(() => ({}));
        if (!r.ok) throw new BadRequestException(`Google no dio el acceso (${j.error ?? r.status}).`);
        return j;
    }

    /** La vuelta de Google. El `state` lo guardamos nosotros y vale una vez: sin él no se conecta nada. */
    async conectar(code: string, state: string): Promise<void> {
        if (!code || !state) throw new BadRequestException('Faltan datos de Google.');
        const userId = await this.redis.get(ESTADO + state);
        if (!userId) throw new BadRequestException('El enlace de conexión expiró. Vuelve a intentarlo.');
        await this.redis.del(ESTADO + state);
        const quien = await this.users.findOne({ where: { id: userId }, select: { id: true, role: true } });
        if (quien?.role !== UserRole.ADMIN) throw new BadRequestException('Solo un superadmin puede conectar la cuenta.');

        const t = await this.pedirToken({ code, redirect_uri: this.redireccion(), grant_type: 'authorization_code' });
        const dados = String(t.scope ?? '').split(' ');
        const faltan = PERMISOS_DE_GOOGLE.filter((p) => p.startsWith('https://') && !dados.includes(p));
        if (faltan.length) throw new BadRequestException('Faltó aceptar permisos en Google: marca todos al conectar.');
        if (!t.refresh_token) throw new BadRequestException('Google no entregó el permiso duradero. Vuelve a conectar.');
        // El correo viene en el id_token que Google acaba de entregarnos a nosotros: solo se lee para mostrarlo.
        const email = JSON.parse(Buffer.from(String(t.id_token ?? '.e30.').split('.')[1], 'base64url').toString('utf8')).email ?? 'cuenta de Google';

        await this.cuentas.createQueryBuilder().delete().execute();
        await this.cuentas.save(this.cuentas.create({ email, refreshToken: t.refresh_token, connectedById: userId }));
        this.token = null;
    }

    async desconectar() {
        const cuenta = await this.cuenta();
        if (cuenta?.refreshToken) {
            await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(cuenta.refreshToken)}`, { method: 'POST' }).catch(() => undefined);
        }
        await this.cuentas.createQueryBuilder().delete().execute();
        this.token = null;
        return { connected: false };
    }

    private async acceso(): Promise<string> {
        const cuenta = await this.cuenta();
        if (!this.configurado() || !cuenta?.refreshToken) throw new ServiceUnavailableException(SIN_GOOGLE);
        if (this.token && this.token.cuenta === cuenta.id && this.token.vence > Date.now()) return this.token.valor;
        try {
            const t = await this.pedirToken({ refresh_token: cuenta.refreshToken, grant_type: 'refresh_token' });
            this.token = { valor: t.access_token, vence: Date.now() + (Number(t.expires_in ?? 3600) - 60) * 1000, cuenta: cuenta.id };
            return this.token.valor;
        } catch (e: any) {
            this.logger.error(`No se pudo usar la cuenta de Google (¿hay que volver a conectarla?): ${e?.message}`);
            throw new ServiceUnavailableException(SIN_GOOGLE);
        }
    }

    private async api(url: string, opciones: RequestInit = {}): Promise<any> {
        const r = await fetch(url, { ...opciones, headers: { Authorization: `Bearer ${await this.acceso()}`, 'Content-Type': 'application/json' } });
        if (r.status === 204) return {};
        const j: any = await r.json().catch(() => ({}));
        if (!r.ok) {
            this.logger.error(`Google respondió ${r.status} en ${url.split('?')[0]}: ${j.error?.message ?? ''}`);
            throw new ServiceUnavailableException(SIN_GOOGLE);
        }
        return j;
    }

    async ocupados(desde: Date, hasta: Date): Promise<{ start: string; end: string }[]> {
        const j = await this.api(`${CALENDARIO}/freeBusy`, {
            method: 'POST',
            body: JSON.stringify({ timeMin: desde.toISOString(), timeMax: hasta.toISOString(), items: [{ id: 'primary' }] }),
        });
        const calendario: any = Object.values(j.calendars ?? {})[0];
        // Si Google no pudo leer el calendario no se asume que está libre.
        if (!calendario || calendario.errors?.length) throw new ServiceUnavailableException(SIN_GOOGLE);
        return calendario.busy ?? [];
    }

    /** Crea el evento con su enlace de Meet e invita por correo. */
    async crearEvento(datos: { titulo: string; descripcion: string; inicio: Date; fin: Date; invitados: string[] }) {
        const base = `${CALENDARIO}/calendars/primary/events`;
        let evento = await this.api(`${base}?conferenceDataVersion=1&sendUpdates=all`, {
            method: 'POST',
            body: JSON.stringify({
                summary: datos.titulo,
                description: datos.descripcion,
                start: { dateTime: datos.inicio.toISOString(), timeZone: 'America/Lima' },
                end: { dateTime: datos.fin.toISOString(), timeZone: 'America/Lima' },
                attendees: datos.invitados.map((email) => ({ email })),
                guestsCanInviteOthers: false,
                conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
            }),
        });
        for (let i = 0; i < 5 && !evento.conferenceData?.entryPoints; i++) {
            await new Promise((ok) => setTimeout(ok, 1000));
            evento = await this.api(`${base}/${evento.id}`);
        }
        const url: string | null = evento.conferenceData?.entryPoints?.find((p: any) => p.entryPointType === 'video')?.uri ?? null;
        return { eventId: evento.id as string, meetUrl: url, meetCode: url ? new URL(url).pathname.slice(1) : null };
    }

    /**
     * Deja la sala abierta (los invitados entran sin que nadie los admita) y con la transcripción automática. Devuelve si Google
     * la dejó encendida; si falla, la reunión sigue en pie.
     */
    async prepararSala(meetCode: string): Promise<boolean> {
        try {
            const sala = await this.api(`${MEET}/spaces/${meetCode}`);
            const campos = 'config.accessType,config.artifactConfig.transcriptionConfig.autoTranscriptionGeneration';
            const nueva = await this.api(`${MEET}/${sala.name}?updateMask=${campos}`, {
                method: 'PATCH',
                body: JSON.stringify({ config: { accessType: 'OPEN', artifactConfig: { transcriptionConfig: { autoTranscriptionGeneration: 'ON' } } } }),
            });
            return nueva.config?.artifactConfig?.transcriptionConfig?.autoTranscriptionGeneration === 'ON';
        } catch {
            return false;
        }
    }

    private async todas(url: string, campo: string): Promise<any[]> {
        const salida: any[] = [];
        let pagina = '';
        do {
            const j = await this.api(`${url}${url.includes('?') ? '&' : '?'}pageSize=100${pagina ? `&pageToken=${pagina}` : ''}`);
            salida.push(...(j[campo] ?? []));
            pagina = j.nextPageToken ?? '';
        } while (pagina && salida.length < 5000);
        return salida;
    }

    /**
     * La transcripción de lo hablado en esa sala desde `desde`: «[hora] Nombre: texto». `enCurso` si la reunión o su
     * transcripción siguen abiertas; texto vacío si todavía no hay líneas.
     */
    async transcripcion(meetCode: string, desde: Date): Promise<{ enCurso: boolean; texto: string }> {
        const filtro = encodeURIComponent(`space.meeting_code = "${meetCode}"`);
        const conferencias = (await this.todas(`${MEET}/conferenceRecords?filter=${filtro}`, 'conferenceRecords'))
            .filter((c) => !c.startTime || new Date(c.startTime) >= desde)
            .sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));
        const hora = new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', hour12: false });
        const partes: string[] = [];
        let enCurso = false;
        for (const c of conferencias) {
            if (!c.endTime) enCurso = true;
            const transcripciones = await this.todas(`${MEET}/${c.name}/transcripts`, 'transcripts');
            if (!transcripciones.length) continue;
            const personas = await this.todas(`${MEET}/${c.name}/participants`, 'participants');
            const nombres = new Map<string, string>(personas.map((p) => [p.name, p.signedinUser?.displayName || p.anonymousUser?.displayName || p.phoneUser?.displayName || 'Sin nombre']));
            for (const t of transcripciones) {
                if (t.state === 'STARTED') enCurso = true;
                for (const l of await this.todas(`${MEET}/${t.name}/entries`, 'transcriptEntries')) {
                    partes.push(`[${l.startTime ? hora.format(new Date(l.startTime)) : '--:--'}] ${nombres.get(l.participant) ?? 'Sin nombre'}: ${String(l.text ?? '').trim()}`);
                }
            }
        }
        return { enCurso, texto: partes.join('\n') };
    }

    async borrarEvento(eventId: string): Promise<void> {
        await this.api(`${CALENDARIO}/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=all`, { method: 'DELETE' });
    }
}
