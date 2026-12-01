import { limpiarObjetivo } from './objetivo-ia';
import { expandirCanales, inicioDeMes, medianocheDeLima, periodoDe } from './resultados-en-vivo';

const AHORA = new Date('2026-12-02T15:00:00Z');

describe('el objetivo que entiende la IA se acota', () => {
    it('sin objetivo no vale', () => {
        expect(() => limpiarObjetivo({ resultados: [] }, ['falabella'], AHORA)).toThrow();
        expect(() => limpiarObjetivo(null, [], AHORA)).toThrow();
    });

    it('arma resultados que se miden solos, con el periodo y la unidad por defecto', () => {
        const r = limpiarObjetivo({
            titulo: '50 mil soles en ventas', fechaLimite: '2026-12-31',
            resultados: [
                { titulo: 'Ventas en Falabella', meta: 40000, tipo: 'ventas', canales: ['Falabella'], desde: null },
                { titulo: 'Ventas web', meta: 5000, tipo: 'ventas', canales: ['web'], desde: '2026-12-05' },
                { titulo: 'Pedidos', meta: 300, tipo: 'pedidos' },
            ],
        }, ['falabella', 'mercadolibre'], AHORA);
        expect(r.dueDate).toBe('2026-12-31');
        expect(r.results[0]).toMatchObject({ unit: 'S/', fuente: { tipo: 'ventas', canales: ['falabella'], desde: '2026-12-01' }, motivo: null });
        expect(r.results[1].fuente).toEqual({ tipo: 'ventas', canales: ['web'], desde: '2026-12-05' });
        expect(r.results[2]).toMatchObject({ unit: 'pedidos', fuente: { tipo: 'pedidos', canales: [] } });
    });

    it('un canal que la tienda no tiene no se mide con otro: queda manual y dice por qué', () => {
        const r = limpiarObjetivo({ titulo: 'Meta', resultados: [{ titulo: 'Ventas en Intercorp', meta: 2000, tipo: 'ventas', canales: ['intercorp'] }, { titulo: 'Mejorar la reputación', meta: 10, tipo: 'manual', motivo: 'Es una calificación del canal' }] }, ['falabella'], AHORA);
        expect(r.results[0]).toMatchObject({ fuente: null, motivo: 'El canal intercorp no está conectado en esta tienda.' });
        expect(r.results[1]).toMatchObject({ fuente: null, motivo: 'Es una calificación del canal' });
    });

    it('descarta lo mal formado y limita la cantidad', () => {
        const r = limpiarObjetivo({
            titulo: 'Meta', fechaLimite: 'pronto',
            resultados: [{ titulo: 'sin meta', tipo: 'ventas' }, { titulo: 'x', meta: 5 }, { titulo: 'negativa', meta: -3, tipo: 'pedidos' }, ...Array.from({ length: 20 }, (_, i) => ({ titulo: `Resultado ${i}`, meta: 10, tipo: 'pedidos' }))],
        }, [], AHORA);
        expect(r.dueDate).toBeNull();
        expect(r.results).toHaveLength(8);
        expect(r.results.every((x) => x.target > 0)).toBe(true);
    });
});

describe('el periodo de un resultado', () => {
    it('empieza el día dicho o el primero del mes de Lima, y termina el día límite', () => {
        expect(inicioDeMes(AHORA)).toBe('2026-12-01');
        expect(inicioDeMes(new Date('2026-12-01T03:00:00Z'))).toBe('2026-11-01'); // todavía es 30 de noviembre en Lima
        expect(periodoDe({}, '2026-12-31', AHORA)).toEqual({ desde: '2026-12-01', hasta: '2026-12-31' });
        expect(periodoDe({ desde: '2026-11-15' }, null, AHORA)).toEqual({ desde: '2026-11-15', hasta: null });
        expect(medianocheDeLima('2026-12-01').toISOString()).toBe('2026-12-01T05:00:00.000Z');
    });

    it('«web» agrupa WooCommerce y Shopify', () => {
        expect(expandirCanales(['web', 'falabella', 'shopify'])).toEqual(['woocommerce', 'shopify', 'falabella']);
        expect(expandirCanales(undefined)).toEqual([]);
    });
});
