import { armarProductoIntercorp, DatosParaIntercorp, digitoDeControlEan, upcInterno } from './producto-intercorp';
import type { AtributoIntercorp } from './intercorp-api.service';

const atributo = (over: Partial<AtributoIntercorp>): AtributoIntercorp => ({
    id: 'a', name: 'A', isRequired: false, isStockKeepingUnit: false, tipo: 'Texto', valores: [], crudo: { categoryIds: ['c1'], specificationFieldType: { fieldTypeName: over.tipo ?? 'Texto' } }, ...over,
});

const base = (over: Partial<DatosParaIntercorp> = {}): DatosParaIntercorp => ({
    cuenta: 'TIENDAPRUEBA',
    nombre: 'Audífonos Bluetooth X1 - Negro',
    descripcionHtml: '<p>Audífonos <b>inalámbricos</b></p>',
    upc: '2026101400016',
    precio: 60,
    stock: 7,
    alto: 7, ancho: 5, largo: 3, pesoKg: 0.5,
    imagenes: ['https://static.sellercenter.pe/images/a.jpg'],
    categoria: { id: 'c1', name: 'Audífonos Bluetooth', namePath: 'Tecnología/Audio/Audífonos Bluetooth', path: 'x/', parentId: 'p' },
    marca: { id: 'm1', name: 'SOMOSTEL' },
    tiendas: [{ id: 'plazavea', name: 'Plaza Vea', code: 'PLAZAVEA', accountName: 'plazavea' }],
    atributos: [
        atributo({ id: 'col', name: 'Color', isRequired: true, tipo: 'Combo', valores: [{ fieldValueId: 30, value: 'Negro' }, { fieldValueId: 31, value: 'Beige' }] }),
        atributo({ id: 'bt', name: 'Bluetooth', tipo: 'Radio', valores: [{ fieldValueId: 1, value: 'Sí' }, { fieldValueId: 2, value: 'No' }] }),
        atributo({ id: 'alto', name: 'Alto', isRequired: true, tipo: 'Número' }),
        atributo({ id: 'gar', name: 'Garantía', isRequired: true, tipo: 'Texto' }),
    ],
    valores: { Color: 'negro', bluetooth: 'si', 'Garantía': '6 meses' },
    ...over,
});

describe('Intercorp: armar el producto', () => {
    it('arma el cuerpo como el portal: un SKU con UPC, gramos, HTML y los atributos con su id de valor', () => {
        const { cuerpo, errores } = armarProductoIntercorp(base());
        expect(errores).toEqual([]);
        expect(cuerpo).toMatchObject({
            accountName: 'TIENDAPRUEBA', id: null, name: 'Audífonos Bluetooth X1 - Negro', description: '<p>Audífonos <b>inalámbricos</b></p>',
            brand: { id: 'm1', name: 'SOMOSTEL', isActive: true },
            category: { id: 'c1', namePath: 'Tecnología/Audio/Audífonos Bluetooth/' },
            marketplaces: [{ id: 'plazavea', accountName: 'plazavea' }],
        });
        const sku = cuerpo!.skus[0];
        expect(sku).toMatchObject({ id: null, upc: '2026101400016', price: { listPrice: 60, price: null }, inventory: { totalQuantity: 7 }, skuSpecifications: [] });
        expect(sku.dimension).toEqual({ height: 7, length: 3, weight: 500, width: 5, cubicWeight: '105' });
        const porNombre = Object.fromEntries(cuerpo!.productSpecifications.map((s: any) => [s.name, s.specificationFieldValues[0]]));
        expect(porNombre.Color).toEqual({ fieldValueId: 30, value: 'Negro', isActive: true });
        expect(porNombre.Bluetooth).toEqual({ fieldValueId: 1, value: 'Sí', isActive: true });
        expect(porNombre.Alto).toEqual({ fieldValueId: null, value: '7', isActive: true }); // tomado del paquete
        expect(porNombre['Garantía'].value).toBe('6 meses');
    });

    it('explica todo lo que falta antes de enviar', () => {
        const { cuerpo, errores } = armarProductoIntercorp(base({ upc: '', imagenes: [], valores: { Color: 'Fucsia' }, marca: { id: '', name: '' }, pesoKg: null }));
        expect(cuerpo).toBeNull();
        expect(errores).toEqual(expect.arrayContaining([
            'Falta el UPC (código de barras) del producto.',
            'Falta al menos una foto.',
            'Falta la marca (tiene que existir en Intercorp).',
            'Falta el peso del paquete.',
            '«Fucsia» no es un valor de «Color» en Intercorp.',
            'Falta el atributo obligatorio «Garantía».',
        ]));
    });

    it('un opcional con valor inválido no bloquea: se avisa y no se envía', () => {
        const { cuerpo, avisos } = armarProductoIntercorp(base({ valores: { Color: 'Negro', Bluetooth: 'Tal vez', 'Garantía': '1 año' } }));
        expect(cuerpo).not.toBeNull();
        expect(avisos[0]).toContain('Bluetooth');
        expect(cuerpo!.productSpecifications.some((s: any) => s.name === 'Bluetooth')).toBe(false);
    });

    it('oferta solo si es menor que el precio', () => {
        expect(armarProductoIntercorp(base({ precioOferta: 70 })).errores).toContain('El precio de oferta tiene que ser menor que el precio normal.');
        expect(armarProductoIntercorp(base({ precioOferta: 50, ofertaDesde: '2026-12-10', ofertaHasta: '2026-12-20' })).cuerpo!.skus[0].price)
            .toEqual({ listPrice: 60, price: 50, priceValidFrom: '2026-12-10', priceValidUntil: '2026-12-20' });
    });
});

describe('Intercorp: UPC interno', () => {
    it('EAN-13 que empieza con la fecha y tiene un dígito de control válido', () => {
        // EAN-13 conocido: 4006381333931. (Los de la cuenta real, como 2026101400012, son fecha + correlativo sin dígito de control.)
        expect(digitoDeControlEan('400638133393')).toBe('1');
        const upc = upcInterno(new Date('2026-12-05T12:00:00Z'), 7);
        expect(upc).toMatch(/^2026120500\d{3}$/);
        expect(upc).toHaveLength(13);
        expect(digitoDeControlEan(upc.slice(0, 12))).toBe(upc[12]);
    });
});

describe('Intercorp: valor de una lista cerrada', () => {
    const { opcionDeLista } = require('./producto-intercorp');
    const valores = [{ fieldValueId: 1, value: 'Sí' }, { fieldValueId: 2, value: 'No' }, { fieldValueId: 3, value: 'Negro' }, { fieldValueId: 4, value: 'Verde claro' }, { fieldValueId: 5, value: 'Verde oscuro' }];
    it('acepta tildes, mayúsculas y signos; uno que lo contenga solo si no hay duda', () => {
        expect(opcionDeLista(valores, 'si')?.value).toBe('Sí');
        expect(opcionDeLista(valores, 'NEGRO.')?.value).toBe('Negro');
        expect(opcionDeLista(valores, 'Negro mate')?.value).toBe('Negro');
        expect(opcionDeLista(valores, 'Verde')).toBeNull(); // claro u oscuro: no se adivina
        expect(opcionDeLista(valores, 'Azul')).toBeNull();
        expect(opcionDeLista(valores, 'casino')).toBeNull();
    });
});
