import { cuandoSePregunta, rondaAnterior, rondaDe, respuestasDeRonda } from './checkins';

// Lunes 30 de noviembre de 2026. 09:00 en Lima = 14:00 UTC.
const lima = (iso: string) => new Date(`${iso}-05:00`);

describe('la ronda de un check-in (lunes a las 9:00, hora de Lima)', () => {
    const LUNES = 1;

    it('desde el lunes 9:00 la ronda es ese lunes, y antes de esa hora sigue la del lunes anterior', () => {
        expect(rondaDe(lima('2026-11-30T09:00:00'), LUNES)).toBe('2026-11-30');
        expect(rondaDe(lima('2026-11-30T17:30:00'), LUNES)).toBe('2026-11-30');
        expect(rondaDe(lima('2026-11-30T08:59:00'), LUNES)).toBe('2026-11-23');
    });

    it('a mitad de semana la ronda es la del último lunes; el domingo todavía es la de esa semana', () => {
        expect(rondaDe(lima('2026-12-02T12:00:00'), LUNES)).toBe('2026-11-30');
        expect(rondaDe(lima('2026-12-06T23:30:00'), LUNES)).toBe('2026-11-30');
        expect(rondaDe(lima('2026-12-07T09:00:00'), LUNES)).toBe('2026-12-07');
    });

    it('usa la hora de Lima, no la universal: las 23:00 de Lima ya son el día siguiente en UTC', () => {
        // Domingo 6 a las 23:00 de Lima = lunes 7 a las 04:00 UTC: en Lima todavía no empezó la nueva ronda.
        expect(rondaDe(new Date('2026-12-07T04:00:00Z'), LUNES)).toBe('2026-11-30');
    });

    it('otros días de la semana y cruce de mes y de año', () => {
        expect(rondaDe(lima('2026-12-03T10:00:00'), 5)).toBe('2026-11-27'); // viernes
        expect(rondaDe(lima('2026-12-04T10:00:00'), 5)).toBe('2026-12-04');
        expect(rondaDe(lima('2027-01-02T10:00:00'), 3)).toBe('2026-12-30'); // miércoles
        expect(rondaDe(lima('2026-12-06T10:00:00'), 7)).toBe('2026-12-06'); // domingo
    });

    it('la ronda anterior es siete días antes', () => {
        expect(rondaAnterior('2026-11-30')).toBe('2026-11-23');
        expect(rondaAnterior('2027-01-04')).toBe('2026-12-28');
    });

    it('lo dice con palabras', () => {
        expect(cuandoSePregunta(1)).toBe('cada lunes a las 9:00');
        expect(cuandoSePregunta(5)).toBe('cada viernes a las 9:00');
    });
});

describe('respuestas de una ronda', () => {
    const r = (id: string, round: string, hora: number, authorId = 'u1') => ({ id, round, body: id, authorId, authorName: 'Ana', side: 'synkro' as const, createdAt: new Date(`2026-12-01T${hora}:00:00Z`) });

    it('solo las de esa ronda, en orden de llegada, marcando las propias', () => {
        const filas = [r('b', '2026-11-30', 15, 'u2'), r('a', '2026-11-30', 10), r('vieja', '2026-11-23', 9)];
        const resultado = respuestasDeRonda(filas, '2026-11-30', 'u1');
        expect(resultado.map((x) => x.id)).toEqual(['a', 'b']);
        expect(resultado.map((x) => x.mia)).toEqual([true, false]);
    });
});
