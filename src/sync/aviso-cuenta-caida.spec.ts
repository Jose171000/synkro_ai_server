import { AvisoDeCuentaCaida, FALLAS_PARA_AVISAR } from './aviso-cuenta-caida';

/** Redis mínimo en memoria (incr, expire, get, set NX, del). */
function redisFalso() {
    const datos = new Map<string, string>();
    return {
        datos,
        incr: jest.fn(async (k: string) => { const n = Number(datos.get(k) ?? 0) + 1; datos.set(k, String(n)); return n; }),
        expire: jest.fn(async () => 1),
        get: jest.fn(async (k: string) => datos.get(k) ?? null),
        set: jest.fn(async (k: string, v: string, ..._resto: any[]) => { if (datos.has(k)) return null; datos.set(k, v); return 'OK'; }),
        del: jest.fn(async (...ks: string[]) => { ks.forEach((k) => datos.delete(k)); return ks.length; }),
    };
}

const cuenta = { id: 'c1', marketplace: 'intercorp', canal: 'Intercorp', nombre: 'Intercorp - Nodo Shop', ownerId: 'u1' };

describe('Aviso de cuenta que no responde', () => {
    it('no avisa por una o dos fallas sueltas', async () => {
        const avisar = jest.fn();
        const a = new AvisoDeCuentaCaida(redisFalso() as any, avisar);
        for (let i = 1; i < FALLAS_PARA_AVISAR; i++) await a.fallo(cuenta, 'corte');
        expect(avisar).not.toHaveBeenCalled();
    });

    it('avisa una sola vez tras varias fallas seguidas, con el motivo', async () => {
        const avisar = jest.fn();
        const a = new AvisoDeCuentaCaida(redisFalso() as any, avisar);
        for (let i = 0; i < FALLAS_PARA_AVISAR + 4; i++) await a.fallo(cuenta, 'Intercorp rechazó el acceso: el correo o la contraseña no son correctos');
        expect(avisar).toHaveBeenCalledTimes(1);
        const [ownerId, aviso] = avisar.mock.calls[0];
        expect(ownerId).toBe('u1');
        expect(aviso).toMatchObject({ type: 'connection', severity: 'error', marketplace: 'intercorp', meta: { connectionId: 'c1' } });
        expect(aviso.title).toBe('Intercorp no responde: Intercorp - Nodo Shop');
        expect(aviso.body).toContain('la contraseña no son correctos.');
    });

    it('una respuesta buena reinicia la cuenta; si se había avisado, avisa que volvió', async () => {
        const avisar = jest.fn();
        const redis = redisFalso();
        const a = new AvisoDeCuentaCaida(redis as any, avisar);
        await a.fallo(cuenta, 'x');
        await a.funciono(cuenta); // sin aviso previo: no dice nada
        expect(avisar).not.toHaveBeenCalled();
        for (let i = 0; i < FALLAS_PARA_AVISAR; i++) await a.fallo(cuenta, 'x');
        await a.funciono(cuenta);
        expect(avisar).toHaveBeenCalledTimes(2);
        expect(avisar.mock.calls[1][1]).toMatchObject({ severity: 'success', title: 'Intercorp volvió a responder: Intercorp - Nodo Shop' });
        expect(redis.datos.size).toBe(0);
    });

    it('un error de Redis nunca rompe la consulta', async () => {
        const roto = { incr: jest.fn(async () => { throw new Error('redis caído'); }), get: jest.fn(async () => { throw new Error('x'); }) } as any;
        const a = new AvisoDeCuentaCaida(roto, jest.fn());
        await expect(a.fallo(cuenta, 'x')).resolves.toBeUndefined();
        await expect(a.funciono(cuenta)).resolves.toBeUndefined();
    });
});
