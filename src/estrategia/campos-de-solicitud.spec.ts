import { camposQueFaltan, CAMPOS_POR_TIPO, describirDatos, limpiarDatos, tieneEsquema, tituloDe } from './campos-de-solicitud';
import { TIPOS_GESTIONADA } from './entities/strategy-request.entity';

describe('campos de cada tipo de solicitud', () => {
    it('cada tipo de una tienda gestionada tiene su esquema', () => {
        for (const tipo of Object.keys(TIPOS_GESTIONADA)) expect(tieneEsquema(tipo)).toBe(true);
        expect(tieneEsquema('capacitacion')).toBe(false);
    });

    it('lo que llega se reduce a los campos del tipo y cada valor se comprueba', () => {
        const d = limpiarDatos('crear_productos', {
            nombre: '  Sandalia   Brisa ', material: 'cuero', tallas: '36 a 40', precio: '129,50', sku: '', canales: ['Falabella', 'falabella', 'amazon', 'web'],
            fotos: ['https://res.cloudinary.com/a/1.jpg', 'http://malo.test/x.jpg', 'ftp://otro', 5], campoAjeno: 'x', notas: 7,
        });
        expect(d).toEqual({ nombre: 'Sandalia Brisa', material: 'cuero', tallas: '36 a 40', precio: 129.5, canales: ['falabella', 'web'], fotos: ['https://res.cloudinary.com/a/1.jpg'] });
        expect(limpiarDatos('prender_apagar', { productos: 'Botas', accion: 'borrar', canales: [] })).toEqual({ productos: 'Botas' });
        expect(limpiarDatos('precios_promociones', { desde: '2026-12-01', hasta: 'mañana', productos: 'x' })).toEqual({ productos: 'x', desde: '2026-12-01' });
        expect(limpiarDatos('otra', null)).toEqual({});
    });

    it('dice qué falta: lo requerido sin valor y las fotos que no llegan al mínimo', () => {
        const d = limpiarDatos('crear_productos', { nombre: 'Sandalia', material: 'cuero', tallas: '36', precio: 129, canales: ['falabella'], fotos: ['https://x.test/1.jpg', 'https://x.test/2.jpg'] });
        expect(camposQueFaltan('crear_productos', d).map((c) => c.clave)).toEqual(['sku', 'fotos']);
        expect(camposQueFaltan('contenido', {}).map((c) => c.clave)).toEqual(['que', 'donde']);
        expect(camposQueFaltan('contenido', limpiarDatos('contenido', { que: 'Posts', donde: 'Instagram' }))).toEqual([]);
        expect(CAMPOS_POR_TIPO.crear_productos.filter((c) => c.requerido)).toHaveLength(7);
    });

    it('escribe los datos en líneas, con lo que falta, y arma el título', () => {
        const d = limpiarDatos('prender_apagar', { productos: 'Bota Sierra\nMocasín Río', accion: 'apagar', canales: ['falabella', 'mercadolibre'] });
        expect(describirDatos('prender_apagar', d)).toBe('Qué productos: Bota Sierra\nMocasín Río\nQué hacer: Apagar\nEn qué canales: Falabella, Mercado Libre');
        expect(describirDatos('otra', {})).toContain('Falta por completar: Qué necesitas');
        expect(tituloDe('prender_apagar', d, 'Prender o apagar productos')).toBe('Prender o apagar productos: Bota Sierra');
        expect(tituloDe('otra', {}, 'Otra solicitud operativa')).toBe('Otra solicitud operativa');
    });
});
