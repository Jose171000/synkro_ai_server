import { horarioDeAtencion, huecosLibres } from './horarios';

const H = horarioDeAtencion({} as any);
const iso = (d: Date[]) => d.map((x) => x.toISOString());

describe('horario de atención (hora de Lima)', () => {
    it('por defecto, lunes a viernes de 9:00 a 18:00 en bloques de 30 minutos', () => {
        expect(H).toMatchObject({ dias: [1, 2, 3, 4, 5], desde: 540, hasta: 1080, minutos: 30 });
        expect(horarioDeAtencion({ REUNION_DIAS: '1,6', REUNION_DESDE: '10:00', REUNION_HASTA: '12:00', REUNION_MINUTOS: '60' } as any))
            .toMatchObject({ dias: [1, 6], desde: 600, hasta: 720, minutos: 60 });
        expect(horarioDeAtencion({ REUNION_MINUTOS: '5' } as any).minutos).toBe(30);
    });

    // Lunes 30 de noviembre de 2026, 08:00 en Lima (13:00 UTC).
    const ahora = new Date('2026-11-30T13:00:00Z');

    it('respeta la anticipación, no ofrece fines de semana y las 9:00 de Lima son las 14:00 UTC', () => {
        const libres = huecosLibres(H, [], ahora);
        expect(libres[0].toISOString()).toBe('2026-11-30T15:00:00.000Z');
        expect(libres.some((d) => [0, 6].includes(new Date(d.getTime() - 5 * 3600000).getUTCDay()))).toBe(false);
        expect(iso(libres)).toContain('2026-12-01T14:00:00.000Z');
        expect(iso(libres)).toContain('2026-12-01T22:30:00.000Z');
        expect(iso(libres)).not.toContain('2026-12-01T23:00:00.000Z');
    });

    it('quita lo que choca con algo ocupado, aunque sea en parte, y deja lo que solo lo toca', () => {
        const libres = iso(huecosLibres(H, [{ start: '2026-12-01T14:15:00Z', end: '2026-12-01T15:00:00Z' }], ahora));
        expect(libres).not.toContain('2026-12-01T14:00:00.000Z');
        expect(libres).not.toContain('2026-12-01T14:30:00.000Z');
        expect(libres).toContain('2026-12-01T15:00:00.000Z');
    });
});
