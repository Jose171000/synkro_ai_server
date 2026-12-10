import { buscarUpcEnTexto, digitoGs1, esCodigoGs1, esCodigoInterno, limpiarUpcEscrito, upcDelProducto, upcGenerado } from './upc';
import { normalizarVision } from '../ai/product-vision.service';

describe('código de barras (UPC/EAN)', () => {
    it('dígito de control GS1 en EAN-13, UPC-A y EAN-8', () => {
        expect(digitoGs1('400638133393')).toBe('1');
        expect(esCodigoGs1('4006381333931')).toBe(true);
        expect(esCodigoGs1('036000291452')).toBe(true); // UPC-A
        expect(esCodigoGs1('96385074')).toBe(true); // EAN-8
        expect(esCodigoGs1('4006381333932')).toBe(false);
        expect(esCodigoGs1('0000000000000')).toBe(false);
        expect(esCodigoGs1('12345')).toBe(false);
    });

    it('los creados por Synkro: 29 + número único + dígito válido, de uso interno (no chocan con productos reales)', () => {
        const a = upcGenerado(1);
        expect(a).toBe('2900000000018');
        expect(esCodigoGs1(a)).toBe(true);
        expect(esCodigoInterno(a)).toBe(true);
        expect(upcGenerado(2)).not.toBe(a);
        expect(esCodigoInterno('4006381333931')).toBe(false);
    });

    it('lo escrito: solo números de 8 a 14, sin exigir dígito de control', () => {
        expect(limpiarUpcEscrito(' 7750-243 000123 ')).toEqual({ codigo: '7750243000123' });
        expect(limpiarUpcEscrito('2026101400012')).toEqual({ codigo: '2026101400012' });
        expect(limpiarUpcEscrito('ABC123')).toEqual({ error: expect.stringContaining('números') });
        expect(limpiarUpcEscrito('1234')).toEqual({ error: expect.stringContaining('8 y 14') });
    });

    it('en el texto: solo con dígito válido; gana el que dice EAN/UPC; con varios sin pista no adivina', () => {
        expect(buscarUpcEnTexto(['<p>Modelo X1. EAN: 4006381333931</p>'])).toBe('4006381333931');
        expect(buscarUpcEnTexto(['Llámanos al 987654321', 'precio 1234567890123'])).toBeNull();
        expect(buscarUpcEnTexto(['Código de barras 4006381333931. Otro 036000291452'])).toBe('4006381333931');
        expect(buscarUpcEnTexto(['4006381333931 y 036000291452'])).toBeNull();
        expect(buscarUpcEnTexto(['4006 3813 3393 1'])).toBe('4006381333931');
    });

    it('del producto: guardado, luego foto, luego texto', () => {
        expect(upcDelProducto({ ean: '111', ean_origen: 'usuario' }, [])).toEqual({ codigo: '111', origen: 'usuario' });
        expect(upcDelProducto({ gtin: '4006381333931' }, [])).toEqual({ codigo: '4006381333931', origen: 'guardado' });
        expect(upcDelProducto({ vision: { barcode: '036000291452' } }, ['EAN 4006381333931'])).toEqual({ codigo: '036000291452', origen: 'foto' });
        expect(upcDelProducto({}, ['EAN 4006381333931'])).toEqual({ codigo: '4006381333931', origen: 'texto' });
        expect(upcDelProducto({}, ['sin código'])).toBeNull();
    });

    it('la foto: un número mal leído (dígito de control inválido) no se guarda', () => {
        expect(normalizarVision({ productType: 'parlante', barcode: '4006 3813 3393 1' })!.barcode).toBe('4006381333931');
        expect(normalizarVision({ productType: 'parlante', barcode: '4006381333932' })!.barcode).toBeNull();
        expect(normalizarVision({ productType: 'parlante' })!.barcode).toBeNull();
    });
});
