import { BLOQUEO_MELI, explicarBloqueoMeli, leerInfracciones } from './moderacion-meli';

describe('por qué Mercado Libre bloqueó una publicación', () => {
    it('lee el motivo y la corrección, sin las etiquetas HTML', () => {
        const r = leerInfracciones({ infractions: [{ reason: '<p>Está en una <b>categoría</b> incorrecta.</p>', remedy: 'Cambia la categoría.' }] });
        expect(r).toEqual({ motivo: 'Está en una categoría incorrecta.', remedio: 'Cambia la categoría.' });
    });

    it('dice el estado y la categoría aunque no haya motivo', () => {
        const texto = explicarBloqueoMeli({ status: 'under_review', sub_status: ['forbidden'] }, null, 'Hogar › Localizadores de Objetos');
        expect(texto.startsWith(BLOQUEO_MELI)).toBe(true);
        expect(texto).toContain('prohibida, en revisión');
        expect(texto).toContain('no entrega el motivo');
        expect(texto).toContain('Localizadores de Objetos');
    });
});
