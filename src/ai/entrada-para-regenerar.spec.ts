import { datosParaRegenerar, descripcionParaLaIA } from './entrada-para-regenerar';

const producto = {
    description: '', aiDescription: null as string | null, packageWeight: 0.25, packageWidth: null,
    aiAttributes: { descriptionHtml: '<p>Hoodie oversize</p>', brand: 'OSWAY', Material: 'Algodón', color: 'Negro', Talla: 'M', Modelo: 'A', _importado: { woocommerce: {} } },
};

describe('lo que recibe «Regenerar con IA»', () => {
    it('usa la descripción guardada y, si no hay, el texto de la ficha HTML', () => {
        expect(descripcionParaLaIA(producto)).toBe('Hoodie oversize');
        expect(descripcionParaLaIA({ ...producto, aiDescription: 'Texto guardado' })).toBe('Texto guardado');
    });

    it('entrega atributos, marca, color y peso', () => {
        expect(datosParaRegenerar(producto)).toEqual({ Material: 'Algodón', Modelo: 'A', Marca: 'OSWAY', 'Color del producto': 'Negro', 'Peso del paquete (kg)': '0.25' });
    });

    it('en un grupo omite lo propio de cada variante; no da por confirmadas las medidas estimadas ni la marca genérica', () => {
        expect(datosParaRegenerar(producto, ['Modelo'])).toEqual({ Material: 'Algodón', Marca: 'OSWAY', 'Peso del paquete (kg)': '0.25' });
        expect(datosParaRegenerar({ ...producto, aiAttributes: { brand: 'GENERICO', estimated: { measures: true } } })).toEqual({});
    });
});
