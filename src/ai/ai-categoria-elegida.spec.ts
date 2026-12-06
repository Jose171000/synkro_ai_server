process.env.DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || 'test';
import { AiService } from './ai.service';

/** Regenerar con IA no reabre la categoría que un producto ya tiene en un canal. */
describe('la categoría ya elegida no se cambia al generar con IA', () => {
    function construir(opts: { categoriaDeLaIa?: string } = {}) {
        const vision: any = { analyze: jest.fn(async () => null) };
        const canales: any = {
            candidatasMeli: jest.fn(async () => [{ categoryId: 'MPE-OTRA', name: 'Hogar › Otra' }]),
            credencialesDe: jest.fn(async () => null),
            requisitos: jest.fn(async () => [{ name: 'COLOR', description: 'Color', example: 'Azul', isRequired: true }]),
        };
        const busqueda: any = { findSimilarCategories: jest.fn(async () => [{ categoryId: opts.categoriaDeLaIa ?? 'MPE-DE-LA-IA', name: 'Otra categoría', requiredAttributes: [] }]) };
        const semilla: any = { generateEmbedding: jest.fn(async () => [0.1]) };
        const service = new AiService(busqueda, semilla, vision, canales, { asegurarImportadas: jest.fn() } as any);
        const create = jest.fn(async (req: any) => {
            const pedido = req.messages[1].content as string;
            if (pedido.includes('REGLAS ESTRICTAS')) {
                return { choices: [{ message: { content: JSON.stringify({ mercadolibre: { title: 'Sábanas', condition: 'new', description: 'x', attributes: { COLOR: 'Azul' } } }) } }] };
            }
            return { choices: [{ message: { content: JSON.stringify({ mercadolibre_category_id: opts.categoriaDeLaIa ?? 'MPE-DE-LA-IA' }) } }] };
        });
        (service as any).openai = { chat: { completions: { create } } };
        return { service, canales, busqueda, create };
    }

    it('con la categoría ya elegida no busca ni clasifica otra, y pide los atributos de la elegida', async () => {
        const { service, canales, busqueda, create } = construir();
        const r = await service.generateProductContent({
            name: 'sábanas', description: 'sábanas', targetMarketplaces: ['mercadolibre'], userId: 'u1',
            categoriasElegidas: { mercadolibre: 'MPE-ELEGIDA' },
        });

        expect(r.categorizedAs.mercadolibre_category_id).toBe('MPE-ELEGIDA');
        expect(r.categoryChecks.mercadolibre).toMatchObject({ id: 'MPE-ELEGIDA', confianza: 'elegida' });
        expect(canales.candidatasMeli).not.toHaveBeenCalled();
        expect(busqueda.findSimilarCategories).not.toHaveBeenCalled();
        expect(canales.requisitos).toHaveBeenCalledWith('mercadolibre', 'MPE-ELEGIDA', 'u1', expect.anything());
        // Solo se hizo la llamada de generación (con las reglas de los canales) y la del paquete, no la de clasificación.
        expect(create).toHaveBeenCalledTimes(2);
        expect((create.mock.calls[0][0].messages[1].content as string)).toContain('REGLAS ESTRICTAS');
    });

    it('sin categoría elegida sigue clasificando como siempre', async () => {
        const { service, canales, busqueda, create } = construir();
        const r = await service.generateProductContent({ name: 'sábanas', description: 'sábanas', targetMarketplaces: ['mercadolibre'], userId: 'u1' });

        expect(busqueda.findSimilarCategories).toHaveBeenCalled();
        expect(canales.candidatasMeli).toHaveBeenCalled();
        expect(r.categorizedAs.mercadolibre_category_id).toBe('MPE-OTRA');
        expect(create).toHaveBeenCalledTimes(4);
    });

    it('es por canal: con la categoría de Mercado Libre elegida y la de otro canal sin elegir, solo se busca la que falta', async () => {
        const { service, busqueda } = construir();
        await service.generateProductContent({
            name: 'sábanas', description: 'sábanas', targetMarketplaces: ['mercadolibre', 'amazon'], userId: 'u1',
            categoriasElegidas: { mercadolibre: 'MPE-ELEGIDA' },
        });
        const canalesBuscados = busqueda.findSimilarCategories.mock.calls.map((c: any[]) => c[1]);
        expect(canalesBuscados).toEqual(['amazon']);
    });
});

describe('Mercado Libre: la categoría se comprueba antes de usarla', () => {
    it('descarta la del predictor si es de otro tipo de producto y no asigna ninguna si ninguna corresponde', async () => {
        const canales: any = { candidatasMeli: jest.fn(async () => [{ categoryId: 'MPE416947', name: 'Hogar › Localizadores de Objetos' }]) };
        const { AiService } = require('./ai.service');
        const service = new AiService({} as any, {} as any, {} as any, canales, {} as any);
        (service as any).openai = { chat: { completions: { create: jest.fn(async () => ({ choices: [{ message: { content: JSON.stringify({ ok: false, motivo: 'un comedero no es un localizador', category_id: null }) } }] })) } } };

        const r = await service.elegirCategoriaMeli('Comedero automático con fuente', '', 'miau smart duo');

        expect(r.id).toBeNull();
        expect(r.motivo).toContain('comedero');
    });
});

describe('Intercorp: categoría por vectores y verificada, como Falabella y Ripley', () => {
    it('busca candidatas por vectores, la elección pasa por la verificación y, si no encaja, busca más por vectores', async () => {
        const busqueda: any = {
            findSimilarCategories: jest.fn(async (_v: any, _canal: string, n: number) =>
                n === 12 ? [{ categoryId: 'IC-PARLANTES', name: 'Tecnología/Audio/Parlantes', requiredAttributes: [] }] : [{ categoryId: 'IC-AUDIFONOS', name: 'Tecnología/Audio/Audífonos', requiredAttributes: [] }]),
        };
        const semilla: any = { generateEmbedding: jest.fn(async () => [0.1]) };
        const canales: any = { credencialesDe: jest.fn(async () => null), requisitos: jest.fn(async () => []) };
        const importar = { asegurarImportadas: jest.fn(async () => undefined) };
        const service = new AiService(busqueda, semilla, { analyze: jest.fn(async () => null) } as any, canales, { asegurarImportadas: jest.fn() } as any, undefined, importar as any);
        (service as any).openai = { chat: { completions: { create: jest.fn(async () => ({ choices: [{ message: { content: JSON.stringify({ intercorp_category_id: 'IC-AUDIFONOS', intercorp: { name: 'Parlante', description: 'x', attributes: {} } }) } }] })) } } };
        const verificada = jest.spyOn(service, 'elegirCategoriaVerificada').mockImplementation(async (canal, _n, _d, candidatas, op: any) => {
            expect(canal).toBe('intercorp');
            expect(candidatas.map((c) => c.categoryId)).toEqual(['IC-AUDIFONOS']);
            expect(op.preferida).toBe('IC-AUDIFONOS');
            const mas = await op.buscarMas(['parlante bluetooth']);
            return { id: mas[0].categoryId, confianza: 'alta', ruta: mas[0].name };
        });

        const r = await service.generateProductContent({ name: 'Parlante bluetooth', description: 'parlante', targetMarketplaces: ['intercorp'], userId: 'u1' });

        expect(importar.asegurarImportadas).toHaveBeenCalledWith('u1');
        expect(verificada).toHaveBeenCalled();
        expect(busqueda.findSimilarCategories.mock.calls.map((c: any[]) => [c[1], c[2]])).toEqual([['intercorp', 8], ['intercorp', 12]]);
        expect(r.categorizedAs.intercorp_category_id).toBe('IC-PARLANTES');
        expect(r.categoryChecks.intercorp).toMatchObject({ id: 'IC-PARLANTES', confianza: 'alta' });
        expect(canales.requisitos).toHaveBeenCalledWith('intercorp', 'IC-PARLANTES', 'u1', expect.anything());
    });
});
