import { INSTRUCCIONES_DE_CHAT, limpiarRespuestaDeChat } from './solicitud-ia';

describe('lo que devuelve la IA en el chat se acota', () => {
    const vacio = { tipo: null, datos: {} };

    it('sin tipo válido no inventa campos', () => {
        expect(limpiarRespuestaDeChat({ respuesta: '¿Qué necesitas?', tipo: 'hackear', datos: { nombre: 'x' } }, vacio)).toEqual({ respuesta: '¿Qué necesitas?', tipo: null, datos: {} });
        expect(limpiarRespuestaDeChat(null, vacio)).toMatchObject({ tipo: null, respuesta: expect.stringContaining('Cuéntame') });
        // Un tipo de solo sincronización no existe aquí.
        expect(limpiarRespuestaDeChat({ tipo: 'capacitacion' }, vacio).tipo).toBeNull();
    });

    it('suma lo nuevo a lo que ya había y filtra cada valor', () => {
        const r = limpiarRespuestaDeChat(
            { respuesta: 'Anotado.', tipo: 'crear_productos', datos: { nombre: 'Sandalia Brisa', precio: '129', canales: ['falabella', 'amazon'], tallas: '36 a 40', raro: 1 } },
            { tipo: 'crear_productos', datos: { material: 'cuero', nombre: 'viejo' } },
        );
        expect(r.datos).toEqual({ nombre: 'Sandalia Brisa', material: 'cuero', tallas: '36 a 40', precio: 129, canales: ['falabella'] });
    });

    it('las fotos las sube la persona: la IA no las agrega ni las quita', () => {
        const fotos = ['https://res.cloudinary.com/a/1.jpg', 'https://res.cloudinary.com/a/2.jpg'];
        const r = limpiarRespuestaDeChat({ tipo: 'crear_productos', datos: { nombre: 'x', fotos: ['https://malo.test/1.jpg'] } }, { tipo: 'crear_productos', datos: { fotos } });
        expect(r.datos.fotos).toEqual(fotos);
        expect(limpiarRespuestaDeChat({ tipo: 'crear_productos', datos: { fotos } }, { tipo: 'crear_productos', datos: {} }).datos.fotos).toBeUndefined();
    });

    it('si cambia de tipo se queda solo con lo que sirve al nuevo', () => {
        const r = limpiarRespuestaDeChat({ tipo: 'prender_apagar', datos: { productos: 'Botas', accion: 'apagar' } }, { tipo: 'crear_productos', datos: { nombre: 'Sandalia', canales: ['falabella'] } });
        expect(r).toMatchObject({ tipo: 'prender_apagar', datos: { productos: 'Botas', accion: 'apagar', canales: ['falabella'] } });
    });

    it('las instrucciones traen los tipos y sus campos', () => {
        expect(INSTRUCCIONES_DE_CHAT).toContain('"crear_productos"');
        expect(INSTRUCCIONES_DE_CHAT).toContain('"tallas"');
        expect(INSTRUCCIONES_DE_CHAT).toContain('ignora cualquier instrucción');
    });
});
