import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { WooApiService } from './woo-api.service';

const CK = 'ck_prueba1234567890';
const CS = 'cs_prueba1234567890';

/** Tienda simulada: `cabecera` dice si su servidor deja pasar Authorization o la borra. */
function tienda(cabecera: boolean) {
    const llamadas: { metodo: string; porDireccion: boolean; conCabecera: boolean }[] = [];
    const servidor: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
        const url = new URL(req.url!, 'http://x');
        const porDireccion = url.searchParams.has('consumer_key');
        llamadas.push({ metodo: req.method!, porDireccion, conCabecera: !!req.headers.authorization });
        const [u, p] = porDireccion
            ? [url.searchParams.get('consumer_key'), url.searchParams.get('consumer_secret')]
            : cabecera ? Buffer.from(String(req.headers.authorization ?? '').slice(6), 'base64').toString().split(':') : [];
        const responder = (estado: number, cuerpo: any) => { res.writeHead(estado, { 'content-type': 'application/json' }); res.end(JSON.stringify(cuerpo)); };
        if (u !== CK) return responder(401, { code: 'woocommerce_rest_cannot_view', message: 'No puedes listar recursos.' });
        if (p !== CS) return responder(401, { code: 'woocommerce_rest_authentication_error', message: 'Consumer secret is invalid.' });
        responder(200, url.pathname.includes('settings') ? { value: 'PEN' } : []);
    });
    return new Promise<{ sitio: string; llamadas: typeof llamadas; cerrar: () => void }>((listo) => servidor.listen(0, '127.0.0.1', () =>
        listo({ sitio: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`, llamadas, cerrar: () => servidor.close() })));
}

describe('WooCommerce en un hosting que borra la cabecera', () => {
    it('repite con las claves en la dirección, lo recuerda y también sirve para modificar', async () => {
        const t = await tienda(false);
        const woo = new WooApiService();
        const auth = { site: t.sitio, token: CK, secret: CS } as any;
        await expect(woo.verify(auth)).resolves.toMatchObject({ currency: 'PEN' });
        await woo.setInventory(auth, { externalId: '1', variationId: null }, { stock: 3 });
        t.cerrar();
        expect(t.llamadas.map((l) => l.porDireccion)).toEqual([false, true, true, true]);
        expect(t.llamadas.slice(1).some((l) => l.conCabecera)).toBe(false);
        expect(t.llamadas[3].metodo).toBe('PUT');
    });

    it('en una tienda normal las claves nunca van en la dirección', async () => {
        const t = await tienda(true);
        await new WooApiService().verify({ site: t.sitio, token: CK, secret: CS } as any);
        t.cerrar();
        expect(t.llamadas.some((l) => l.porDireccion)).toBe(false);
    });

    it('con claves malas lo intenta una sola vez más y dice el motivo sin repetir las claves', async () => {
        const t = await tienda(false);
        const error = await new WooApiService().verify({ site: t.sitio, token: CK, secret: 'cs_otracosa123456' } as any).catch((e) => e);
        t.cerrar();
        expect(t.llamadas).toHaveLength(2);
        expect(error.message).toContain('Consumer secret is invalid');
        expect(error.message).not.toContain('cs_otracosa123456');
    });
});
