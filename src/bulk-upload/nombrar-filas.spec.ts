import { nombrarFilas } from './bulk-products';

describe('nombrarFilas', () => {
    it('junta las filas seguidas de un mismo aviso', () => {
        expect(nombrarFilas([5])).toBe('Fila 5');
        expect(nombrarFilas([67, 66])).toBe('Filas 66 y 67');
        expect(nombrarFilas(Array.from({ length: 42 }, (_, k) => 35 + k))).toBe('Filas 35 a 76');
        expect(nombrarFilas([35, 38, 40, 41, 42])).toBe('Filas 35, 38 y 40 a 42');
    });
});
