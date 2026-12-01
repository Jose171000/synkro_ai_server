import { limpiarResumen, MAXIMO_DE_PENDIENTES } from './resumen-ia';

describe('lo que devuelve la IA se acota', () => {
    it('sin resumen no vale', () => {
        expect(() => limpiarResumen({ puntos: [] })).toThrow();
        expect(() => limpiarResumen(null)).toThrow();
    });

    it('descarta lo mal formado, limita la cantidad y no deja que la IA ejecute lo del cliente', () => {
        const r = limpiarResumen({
            resumen: 'Hablamos de precios.',
            puntos: ['uno', '', 5, 'dos'],
            pendientes: [
                { titulo: 'ok' },
                { titulo: 'Subir fotos', lado: 'cliente', ejecutor: 'ia', porConfirmar: false },
                { titulo: 'Cambiar precios', lado: 'quien sea', ejecutor: 'ia', cita: 'x'.repeat(900) },
                ...Array.from({ length: 40 }, (_, i) => ({ titulo: `Tarea ${i}`, lado: 'synkro' })),
            ],
        });
        expect(r.puntos).toEqual(['uno', 'dos']);
        expect(r.pendientes).toHaveLength(MAXIMO_DE_PENDIENTES);
        expect(r.pendientes[0]).toMatchObject({ lado: 'cliente', ejecutor: 'persona' });
        expect(r.pendientes[1]).toMatchObject({ lado: 'synkro', porConfirmar: true });
        expect(r.pendientes[1].cita).toHaveLength(500);
    });
});

describe('lo que ya existe se le cuenta a la IA', () => {
    it('lista los pendientes existentes y sin ellos no agrega nada', () => {
        const { pendientesQueYaExisten, INSTRUCCIONES } = require('./resumen-ia');
        expect(pendientesQueYaExisten(['Lanzar creativos', 'Cambiar el correo'])).toBe('\n\nPendientes que ya existen:\n- Lanzar creativos\n- Cambiar el correo');
        expect(pendientesQueYaExisten([])).toBe('');
        expect(pendientesQueYaExisten(undefined)).toBe('');
        expect(INSTRUCCIONES).toContain('no los repitas');
        expect(INSTRUCCIONES).toContain('máximo 70 palabras');
    });
});
