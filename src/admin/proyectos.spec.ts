import { diasHabilesHasta, esDiaHabil, feriadosDePeru, situacionDeProyecto, sumarDiasHabiles } from './proyectos';

const proyecto = (over: any = {}) => ({ amount: 1000, includesIgv: true, upfrontPercent: 50, startDate: null, businessDays: 45, dueDate: null, deliveredAt: null, ...over });

describe('días hábiles en Perú', () => {
    it('conoce los 16 feriados, incluida Semana Santa de cada año', () => {
        expect(feriadosDePeru(2026)).toHaveLength(16);
        expect(feriadosDePeru(2026)).toEqual(expect.arrayContaining(['2026-04-02', '2026-04-03', '2026-07-23', '2026-12-09']));
        expect(feriadosDePeru(2027)).toEqual(expect.arrayContaining(['2027-03-25', '2027-03-26']));
    });

    it('no son hábiles ni los fines de semana ni los feriados', () => {
        expect(esDiaHabil('2026-12-07')).toBe(true); // lunes
        expect(esDiaHabil('2026-12-05')).toBe(false); // sábado
        expect(esDiaHabil('2026-12-08')).toBe(false); // Inmaculada Concepción
    });

    it('cuenta desde el día siguiente, saltando lo que no se trabaja', () => {
        // Viernes 4 de diciembre + 3 hábiles: lunes 7, jueves 10 y viernes 11 (8 y 9 son feriado).
        expect(sumarDiasHabiles('2026-12-04', 3)).toBe('2026-12-11');
        expect(diasHabilesHasta('2026-12-04', '2026-12-11')).toBe(3);
        expect(diasHabilesHasta('2026-12-11', '2026-12-04')).toBe(-3);
    });
});

describe('situación de un proyecto', () => {
    it('sin primer pago el plazo no corre y solo toca cobrar el adelanto', () => {
        const s = situacionDeProyecto(proyecto(), 0, '2026-12-01');
        expect(s).toMatchObject({ entrega: 'esperando_pago', fechaLimite: null, inicial: 500, porCobrarAhora: 500, saldo: 1000, abierto: true });
    });

    it('desde el primer pago corren 45 días hábiles', () => {
        const s = situacionDeProyecto(proyecto({ startDate: '2026-12-01' }), 500, '2026-12-01');
        expect(s.fechaLimite).toBe(sumarDiasHabiles('2026-12-01', 45));
        expect(s).toMatchObject({ entrega: 'en_curso', diasHabiles: 45, porCobrarAhora: 0, saldo: 500 });
    });

    it('avisa cuando vence, y marca el atraso', () => {
        const p = proyecto({ startDate: '2026-10-01', dueDate: '2026-12-04' });
        expect(situacionDeProyecto(p, 500, '2026-12-02').entrega).toBe('por_vencer');
        expect(situacionDeProyecto(p, 500, '2026-12-04').entrega).toBe('vence_hoy');
        expect(situacionDeProyecto(p, 500, '2026-12-07')).toMatchObject({ entrega: 'atrasado', diasHabiles: -1 });
    });

    it('entregado: toca cobrar el saldo, y se cierra cuando está pagado', () => {
        const p = proyecto({ startDate: '2026-10-01', dueDate: '2026-12-04', deliveredAt: '2026-12-03' });
        expect(situacionDeProyecto(p, 500, '2026-12-10')).toMatchObject({ entrega: 'entregado', entregadoATiempo: true, porCobrarAhora: 500, abierto: true });
        expect(situacionDeProyecto(p, 1000, '2026-12-10')).toMatchObject({ saldo: 0, porCobrarAhora: 0, abierto: false });
    });

    it('con el IGV aparte, el total y el adelanto lo suman', () => {
        expect(situacionDeProyecto(proyecto({ includesIgv: false, upfrontPercent: 100 }), 0, '2026-12-01')).toMatchObject({ inicial: 1180, saldo: 1180 });
    });
});
