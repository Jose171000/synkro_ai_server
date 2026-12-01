import { esRepetido, raices, sinRepetidos } from './pendientes';

describe('pendientes repetidos', () => {
    it('las raíces ignoran tildes, mayúsculas y palabras vacías', () => {
        expect([...raices('Lanzar los NUEVOS creativos para Navidad')].sort()).toEqual(['creat', 'lanza', 'navid', 'nuevo']);
    });

    it('reconoce el mismo pendiente dicho con otras palabras', () => {
        const existentes = ['Lanzar nuevos creativos para Navidad'];
        expect(esRepetido('Crear y lanzar nuevos creativos para Navidad y promociones', existentes)).toBe(true);
        expect(esRepetido('Lanzamiento de nuevos creativos de Navidad', existentes)).toBe(true);
    });

    it('no confunde pendientes distintos que comparten una palabra', () => {
        const existentes = ['Lanzar nuevos creativos para Navidad'];
        expect(esRepetido('Actualizar el banner de la web para Navidad', existentes)).toBe(false);
        expect(esRepetido('Realizar 10 compras calificadas en Mercado Libre', existentes)).toBe(false);
    });

    it('un título de una sola palabra útil no se compara', () => {
        expect(esRepetido('Navidad', ['Navidad'])).toBe(false);
    });

    it('quita los que ya existen y los que la IA repitió en la misma lista', () => {
        const { quedan, quitados } = sinRepetidos(
            [{ titulo: 'Enviar reporte de ventas del mes' }, { titulo: 'Enviar el reporte de ventas mensual' }, { titulo: 'Cambiar el correo de notificaciones' }, { titulo: 'Subir fotos de la colección' }],
            ['Cambiar correo de notificaciones de ventas al correo corporativo'],
        );
        expect(quedan.map((p) => p.titulo)).toEqual(['Enviar reporte de ventas del mes', 'Subir fotos de la colección']);
        expect(quitados).toBe(2);
    });
});
