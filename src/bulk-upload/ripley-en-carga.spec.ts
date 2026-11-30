import { AiProcessor, ESPERA_ENTRE_ENVIOS_A_RIPLEY_MS, MAX_REINTENTOS_DE_RIPLEY } from './ai.processor';

const SCOPE = { userId: 'u1', storeId: 's1' };

function construir(resultado: any = {}) {
    const apartados = new Set<string>();
    const lote: any = {
        deferPublish: jest.fn(async (_b: string, _c: string, id: string) => { apartados.add(id); return apartados.size; }),
        takeDeferred: jest.fn(async () => { const ids = [...apartados]; apartados.clear(); return ids; }),
    };
    const registro: any = { ripleyPendiente: jest.fn(async () => undefined), pendientesDeRipley: jest.fn(async () => ['p2']), ripleyResultado: jest.fn(async () => undefined) };
    const sync: any = {
        getConnections: jest.fn(async () => [{ id: 'r1', status: 'active', marketplace: 'ripley' }]),
        enqueuePublish: jest.fn(),
        avisarEnvioARipley: jest.fn(async () => undefined),
    };
    const ripley: any = { publicarLote: jest.fn(async () => ({ importId: 9, enviados: [], rechazados: [], porReintentar: [], genericos: [], ...resultado })) };
    const cola: any = { add: jest.fn(async () => undefined) };
    const procesador: any = new AiProcessor({} as any, {} as any, sync, {} as any, lote, registro, undefined, undefined, ripley, cola);
    return { procesador, lote, registro, sync, ripley, cola };
}

describe('Ripley en la carga masiva', () => {
    it('no publica de a uno: aparta los productos y al cerrar la carga deja UN envío con todos', async () => {
        const { procesador, sync, cola, registro } = construir();
        await procesador.publicar('p1', ['ripley'], SCOPE, 'lote-1', {});
        await procesador.publicar('p2', ['ripley'], SCOPE, 'lote-1', {});
        expect(sync.enqueuePublish).not.toHaveBeenCalled();
        expect(registro.ripleyPendiente).toHaveBeenCalledTimes(2);
        expect(cola.add).not.toHaveBeenCalled();

        await procesador.publicarRipleyDelLote('lote-1', ['ripley'], SCOPE, {});
        expect(cola.add).toHaveBeenCalledTimes(1);
        expect(cola.add.mock.calls[0][0]).toBe('enviar-ripley');
        expect(cola.add.mock.calls[0][1]).toMatchObject({ connectionId: 'r1', productIds: ['p1', 'p2'], intento: 0 });
    });

    it('anota el resultado y avisa una sola vez, diciendo qué salió como GENÉRICO', async () => {
        const { procesador, registro, sync } = construir({
            enviados: [{ id: 'p1', sku: 'A' }], genericos: [{ id: 'p1', sku: 'A', marca: 'Acme' }], rechazados: [{ id: 'p2', sku: 'B', motivo: 'Falta el color.' }],
        });
        await procesador.process({ name: 'enviar-ripley', data: { batchId: 'lote-1', ...SCOPE, connectionId: 'r1', productIds: ['p1', 'p2'] } });
        expect(registro.ripleyResultado).toHaveBeenCalledWith('lote-1', expect.objectContaining({ importId: 9 }));
        expect(sync.avisarEnvioARipley).toHaveBeenCalledTimes(1);
        expect(sync.avisarEnvioARipley.mock.calls[0][2].texto).toContain('A («Acme»)');
        expect(sync.avisarEnvioARipley.mock.calls[0][2].texto).toContain('B: Falta el color.');
    });

    it('si Ripley limita las peticiones se vuelve a mandar más tarde y, agotados los intentos, queda como no enviado', async () => {
        const { procesador, cola, registro } = construir({ porReintentar: ['p1'] });
        const datos = { batchId: 'lote-1', ...SCOPE, connectionId: 'r1', productIds: ['p1'] };
        await procesador.process({ name: 'enviar-ripley', data: { ...datos, intento: 0 } });
        expect(cola.add).toHaveBeenCalledWith('enviar-ripley', expect.objectContaining({ productIds: ['p1'], intento: 1 }), expect.objectContaining({ delay: ESPERA_ENTRE_ENVIOS_A_RIPLEY_MS }));

        cola.add.mockClear();
        await procesador.process({ name: 'enviar-ripley', data: { ...datos, intento: MAX_REINTENTOS_DE_RIPLEY } });
        expect(cola.add).not.toHaveBeenCalled();
        expect(registro.ripleyResultado.mock.calls.at(-1)[1].rechazados[0]).toMatchObject({ id: 'p1' });
    });
});
