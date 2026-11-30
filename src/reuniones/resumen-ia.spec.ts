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
