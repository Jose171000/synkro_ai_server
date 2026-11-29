import { avanceDeObjetivo, avanceDeResultado, proyectoEnRiesgo } from './plan.service';

describe('cifras del plan', () => {
    it('el objetivo es el promedio de sus resultados, sin pasar de 100 cada uno', () => {
        expect(avanceDeResultado({ current: 412, target: 600 })).toBe(69);
        expect(avanceDeResultado({ current: 900, target: 600 })).toBe(100);
        expect(avanceDeObjetivo([{ current: 900, target: 600 }, { current: 0, target: 10 }])).toBe(50);
        expect(avanceDeObjetivo([])).toBeNull();
    });

    it('un proyecto está en riesgo con algo vencido o yendo por detrás de sus fechas', () => {
        const p = { startDate: '2026-11-01', endDate: '2026-11-21' };
        expect(proyectoEnRiesgo(p, 90, true, '2026-11-11')).toBe(true);
        expect(proyectoEnRiesgo(p, 40, false, '2026-11-11')).toBe(true);
        expect(proyectoEnRiesgo(p, 50, false, '2026-11-11')).toBe(false);
        expect(proyectoEnRiesgo(p, 100, false, '2026-12-30')).toBe(false);
        expect(proyectoEnRiesgo(p, 99, false, '2026-11-22')).toBe(true);
        expect(proyectoEnRiesgo({ startDate: null, endDate: '2026-11-21' }, 0, false, '2026-11-30')).toBe(false);
        expect(proyectoEnRiesgo(p, null, false, '2026-11-11')).toBe(false);
    });
});
