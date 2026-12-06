import { IntercorpAtributosService, REVISION_INTERCORP_MS } from './intercorp-atributos.service';
import { atributosParaLaIa, firmaDeCategoriaIntercorp, paraGuardarIntercorp } from './producto-intercorp';
import type { AtributoIntercorp } from './intercorp-api.service';

const color = (valores = [{ fieldValueId: 30, value: 'Negro' }, { fieldValueId: 31, value: 'Beige' }]): AtributoIntercorp => ({
    id: 'col', name: 'Color', isRequired: true, isStockKeepingUnit: false, tipo: 'Combo', valores,
    crudo: { categoryIds: ['c1'], specificationFieldValues: valores, specificationFieldType: { fieldTypeName: 'Combo' } },
});
const tiendas = [{ id: 'plazavea', name: 'Plaza Vea', code: 'PV', accountName: 'plazavea' }];

describe('Intercorp: lo guardado de una categoría', () => {
    it('la firma no depende del orden y cambia si cambia un valor, un obligatorio o una tienda', () => {
        const f = firmaDeCategoriaIntercorp([color()], tiendas);
        expect(firmaDeCategoriaIntercorp([color([{ fieldValueId: 31, value: 'Beige' }, { fieldValueId: 30, value: 'Negro' }])], tiendas)).toBe(f);
        expect(firmaDeCategoriaIntercorp([color([{ fieldValueId: 30, value: 'Negro' }])], tiendas)).not.toBe(f);
        expect(firmaDeCategoriaIntercorp([{ ...color(), isRequired: false }], tiendas)).not.toBe(f);
        expect(firmaDeCategoriaIntercorp([color()], [])).not.toBe(f);
    });

    it('se guarda sin la copia de la lista dentro de crudo, pero con lo que necesita el envío', () => {
        const [g] = paraGuardarIntercorp([color()]);
        expect(g.crudo.specificationFieldValues).toBeUndefined();
        expect(g.crudo.categoryIds).toEqual(['c1']);
        expect(g.valores).toHaveLength(2);
    });

    it('para la IA, cada lista cerrada lleva su código para elegir los valores más parecidos', () => {
        expect(atributosParaLaIa([color()])[0]).toMatchObject({ name: 'Color', listCode: 'intercorp:col', options: ['Negro', 'Beige'] });
    });
});

describe('IntercorpAtributosService', () => {
    function construir(guardada: any) {
        const estado = { d: guardada };
        const consultas: string[] = [];
        const repo: any = {
            query: jest.fn(async (sql: string, params: any[]) => {
                consultas.push(sql.trim().split(/\s+/)[0]);
                if (sql.trim().startsWith('SELECT')) return estado.d ? [{ d: estado.d }] : [];
                if (sql.includes('jsonb_set')) { estado.d = { ...estado.d, revisadaEn: params[1] }; return [[], 1]; }
                if (sql.trim().startsWith('UPDATE')) { estado.d = JSON.parse(params[1]); return [[{ id: 'x' }], 1]; }
                return [];
            }),
        };
        const conexiones: any = { findOne: jest.fn(async () => ({ id: 'k1' })) };
        const api: any = { atributosDeCategoria: jest.fn(async () => [color()]), tiendasDeCategoria: jest.fn(async () => tiendas) };
        const sync: any = { getValidConnectionById: jest.fn(async () => ({ secrets: { email: 'a@b.pe' }, accessToken: 'x' })) };
        return { servicio: new IntercorpAtributosService(repo, conexiones, api, sync), api, estado, consultas };
    }
    const guardadaCon = (revisadaEn: Date, atributos = [color()]) => ({
        atributos: paraGuardarIntercorp(atributos), tiendas, firma: firmaDeCategoriaIntercorp(atributos, tiendas), revisadaEn: revisadaEn.toISOString(),
    });

    it('la primera vez consulta a Intercorp y lo guarda', async () => {
        const { servicio, api, estado } = construir(null);
        const r = await servicio.obtener('c1');
        expect(api.atributosDeCategoria).toHaveBeenCalledTimes(1);
        expect(r!.atributos[0].name).toBe('Color');
        expect(estado.d.firma).toBe(r!.firma);
    });

    it('con lo guardado reciente responde al instante y no consulta', async () => {
        const { servicio, api } = construir(guardadaCon(new Date()));
        const r = await servicio.obtener('c1');
        expect(r!.tiendas).toEqual(tiendas);
        expect(api.atributosDeCategoria).not.toHaveBeenCalled();
    });

    it('con lo guardado de antes responde al instante y revisa en segundo plano: si no cambió, solo anota la hora', async () => {
        const vieja = new Date(Date.now() - REVISION_INTERCORP_MS - 1000);
        const { servicio, api, estado, consultas } = construir(guardadaCon(vieja));
        const r = await servicio.obtener('c1');
        expect(r!.revisadaEn).toBe(vieja.toISOString());
        await servicio.revisar('c1'); // espera la que quedó en curso
        expect(api.atributosDeCategoria).toHaveBeenCalledTimes(1);
        expect(consultas.filter((c) => c === 'UPDATE')).toHaveLength(1);
        expect(new Date(estado.d.revisadaEn).getTime()).toBeGreaterThan(vieja.getTime());
    });

    it('si Intercorp cambió la categoría, se actualiza lo guardado', async () => {
        const antes = guardadaCon(new Date(0), [color([{ fieldValueId: 30, value: 'Negro' }])]);
        const { servicio, estado } = construir(antes);
        await servicio.revisar('c1');
        expect(estado.d.firma).not.toBe(antes.firma);
        expect(estado.d.atributos[0].valores).toHaveLength(2);
    });

    it('si Intercorp no responde, queda lo guardado', async () => {
        const antes = guardadaCon(new Date(0));
        const { servicio, api } = construir(antes);
        api.atributosDeCategoria.mockRejectedValue(new Error('caído'));
        expect((await servicio.revisar('c1'))!.firma).toBe(antes.firma);
    });
});
