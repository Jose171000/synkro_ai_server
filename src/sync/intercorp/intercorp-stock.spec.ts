import axios from 'axios';
import { calcularStockIntercorp, skuPermitidoParaIntercorp } from './producto-intercorp';
import { IntercorpApiService } from './intercorp-api.service';

jest.mock('axios');

describe('Intercorp: stock que se envía', () => {
    it('total = disponible de Synkro + lo reservado en Intercorp (esas ventas Synkro ya las descontó)', () => {
        const p = { skus: [{ id: 'S1', inventory: { totalQuantity: 10, reservedQuantity: 2 } }] };
        expect(calcularStockIntercorp(p, 7)).toEqual({ skuId: 'S1', totalQuantity: 9, reservado: 2 });
        expect(calcularStockIntercorp({ skus: [{ id: 'S1' }] }, -3)).toEqual({ skuId: 'S1', totalQuantity: 0, reservado: 0 });
    });

    it('si el producto no tiene exactamente un SKU no se envía nada', () => {
        expect(() => calcularStockIntercorp({ skus: [] }, 1)).toThrow('No se envió nada');
        expect(() => calcularStockIntercorp({ skus: [{ id: 'a' }, { id: 'b' }] }, 1)).toThrow('2 SKU');
    });

    it('todos salen salvo que la lista limite a algunos', () => {
        expect(skuPermitidoParaIntercorp('A1', 'A1, B2')).toBe(true);
        expect(skuPermitidoParaIntercorp('C3', 'A1, B2')).toBe(false);
        expect(skuPermitidoParaIntercorp('C3', '*')).toBe(true);
        expect(skuPermitidoParaIntercorp('C3', '')).toBe(true);
        expect(skuPermitidoParaIntercorp('C3', undefined)).toBe(true);
    });

    it('lee el producto enlazado y escribe el total en su SKU; no toca otro producto', async () => {
        const api = new IntercorpApiService();
        (api as any).token = jest.fn(async () => 'tok');
        (axios.get as jest.Mock).mockResolvedValueOnce({ data: { id: 'P1', skus: [{ id: 'S1', inventory: { totalQuantity: 5, reservedQuantity: 1 } }] } });
        (axios.put as jest.Mock).mockResolvedValueOnce({ data: { ok: true } });
        await api.setInventory({ site: 'a@b.pe', token: 'x' }, { externalId: 'P1', variationId: null }, { stock: 4 });
        expect((axios.put as jest.Mock).mock.calls[0][0]).toMatch(/\/sku\/inventories\/S1$/);
        expect((axios.put as jest.Mock).mock.calls[0][1]).toEqual({ totalQuantity: 5 });

        (axios.get as jest.Mock).mockResolvedValueOnce({ data: { id: 'OTRO', skus: [{ id: 'S9' }] } });
        await expect(api.setInventory({ site: 'a@b.pe', token: 'x' }, { externalId: 'P1', variationId: null }, { stock: 4 })).rejects.toThrow('No se envió nada');
        expect(axios.put).toHaveBeenCalledTimes(1);
    });
});
