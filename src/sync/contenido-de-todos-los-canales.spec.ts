import { aplicarContenidoImportado, contenidoDeItemMeli } from './contenido-importado';
import { medidasDe } from './medidas-de-canal';
import { filasDeProductoShopify } from './shopify/shopify-mapping';
import { filasDeProductoWoo } from './woo/woo-mapping';

const WOO = {
    id: 7, name: 'Polo Stranger', sku: 'OSW01', type: 'simple', status: 'publish', regular_price: '30', manage_stock: true, stock_quantity: 4,
    description: '<!-- wp:paragraph --><p>Polo de algodón</p>[vc_row]<script>x()</script>', short_description: '<p>Polo</p>',
    weight: '250', dimensions: { length: '30', width: '20.2', height: '' },
    brands: [{ name: 'Waufu' }],
    attributes: [{ name: 'Material', options: ['Algodón'] }, { name: 'Color', options: ['Negro'] }],
    categories: [{ name: 'Sin categorizar' }, { name: 'Polos' }], tags: [{ name: 'mujer' }, { name: 'manga, larga' }], images: [],
};
const unidades = { peso: 'g', largo: 'cm' };
const vacio = (): any => ({ aiDescription: null, aiAttributes: null, category: null, aiKeywords: null, packageWidth: null, packageLength: null, packageHeight: null, packageWeight: null });

describe('contenido que se importa de un canal', () => {
    it('WooCommerce: trae descripción limpia, marca, atributos, peso y medidas en kg y cm, categoría y etiquetas', () => {
        const c = filasDeProductoWoo(WOO, [], 'PEN', new Date(), unidades).rows[0].contenido!;
        expect(c).toMatchObject({
            description: '<p>Polo de algodón</p>', shortDescription: '<p>Polo</p>', brand: 'Waufu', category: 'Polos',
            atributos: { Material: 'Algodón', Color: 'Negro' }, medidas: { packageWeight: 0.25, packageLength: 30, packageWidth: 21 },
        });
        expect(c.medidas).not.toHaveProperty('packageHeight');
    });

    it('sin saber las unidades de la tienda no importa peso ni medidas', () => {
        expect(filasDeProductoWoo(WOO, [], 'PEN').rows[0].contenido!.medidas).toBeUndefined();
    });

    it('cada variación lleva su propio valor, su peso y el resto del producto', () => {
        const padre = { ...WOO, type: 'variable', attributes: [{ name: 'Talla', variation: true, options: ['S', 'M'] }, { name: 'Material', options: ['Algodón'] }] };
        const [fila] = filasDeProductoWoo(padre, [{ id: 9, sku: 'OSW01-M', weight: '300', attributes: [{ name: 'Talla', option: 'M' }] }], 'PEN', new Date(), unidades).rows;
        expect(fila.contenido!.atributos).toEqual({ Material: 'Algodón', Talla: 'M' });
        expect(fila.contenido!.medidas).toMatchObject({ packageWeight: 0.3, packageLength: 30 });
    });

    it('Shopify: descripción, marca, atributos, categoría y etiquetas', () => {
        const [fila] = filasDeProductoShopify({
            id: 'gid://shopify/Product/1', title: 'Taza', descriptionHtml: '<p>Cerámica</p>', vendor: 'Waufu', productType: 'Tazas', tags: ['regalo'],
            variants: { nodes: [{ id: 'gid://shopify/ProductVariant/2', sku: 'T-1', title: 'Azul', price: '10', barcode: '775', selectedOptions: [{ name: 'Color', value: 'Azul' }] }] },
        }, 'PEN').rows;
        expect(fila.contenido).toMatchObject({ description: '<p>Cerámica</p>', brand: 'Waufu', category: 'Tazas', tags: ['regalo'], atributos: { Color: 'Azul', EAN: '775' } });
    });

    it('Mercado Libre: lee el peso y las medidas del paquete con su unidad', () => {
        const c = contenidoDeItemMeli({ attributes: [{ id: 'SELLER_PACKAGE_WEIGHT', value_name: '500 g' }, { id: 'SELLER_PACKAGE_HEIGHT', value_name: '10 cm' }] });
        expect(c.medidas).toEqual({ packageWeight: 0.5, packageHeight: 10 });
        expect(medidasDe({ weight: '500' }, { peso: null, largo: null })).toEqual({});
    });
});

describe('la regla para todos los canales: lo del primero se conserva y los demás solo completan', () => {
    it('el segundo canal rellena solo lo que el primero no trajo', () => {
        const producto = vacio();
        aplicarContenidoImportado(producto, 'woocommerce', filasDeProductoWoo(WOO, [], 'PEN', new Date(), unidades).rows[0].contenido!);
        expect(producto.aiAttributes).toMatchObject({ brand: 'Waufu', Material: 'Algodón', Color: 'Negro' });
        expect(producto.aiAttributes.descriptionHtml).toBeUndefined();
        expect(producto).toMatchObject({ aiDescription: 'Polo de algodón\n\nPolo', category: 'Polos', packageWeight: 0.25, packageHeight: null, aiKeywords: ['mujer', 'manga  larga'] });

        aplicarContenidoImportado(producto, 'mercadolibre', { name: 'Otro', description: 'Texto de Mercado Libre', brand: 'Otra', atributos: {}, medidas: { packageWeight: 9, packageHeight: 5 }, category: 'Ropa' });
        // El segundo canal no reemplaza el texto que trajo el primero.
        expect(producto).toMatchObject({ aiDescription: 'Polo de algodón\n\nPolo', category: 'Polos', packageWeight: 0.25, packageHeight: 5 });
        expect(producto.aiAttributes).toMatchObject({ brand: 'Waufu' });
        expect(Object.keys(producto.aiAttributes._importado)).toEqual(['woocommerce', 'mercadolibre']);
    });

    it('libera la ficha HTML que una versión anterior llenó con la descripción de la tienda, y no la de otro origen', () => {
        const c = filasDeProductoWoo(WOO, [], 'PEN', new Date(), unidades).rows[0].contenido!;
        const antes = { ...vacio(), aiAttributes: { descriptionHtml: c.description, _importado: { woocommerce: { description: c.description } } } };
        expect(aplicarContenidoImportado(antes, 'woocommerce', c)).toBe(true);
        expect(antes.aiAttributes.descriptionHtml).toBeUndefined();
        expect(antes.aiDescription).toBe('Polo de algodón\n\nPolo');

        const propia = { ...vacio(), aiAttributes: { descriptionHtml: '<h2>Ficha de la agencia</h2>' } };
        aplicarContenidoImportado(propia, 'woocommerce', c);
        expect(propia.aiAttributes.descriptionHtml).toBe('<h2>Ficha de la agencia</h2>');
        expect(propia.aiDescription).toBe('Polo de algodón\n\nPolo');
    });

    it('un atributo no puede pisar datos internos del producto', () => {
        const producto = vacio();
        aplicarContenidoImportado(producto, 'woocommerce', { name: 'x', description: '', brand: '', atributos: { Estimated: 'si', _ajustes: 'x', Talla: 'M' } });
        expect(Object.keys(producto.aiAttributes).sort()).toEqual(['Talla', '_importado']);
    });

    it('volver a importar no cambia nada', () => {
        const producto = vacio();
        const c = filasDeProductoWoo(WOO, [], 'PEN', new Date(), unidades).rows[0].contenido!;
        expect(aplicarContenidoImportado(producto, 'woocommerce', c)).toBe(true);
        expect(aplicarContenidoImportado(producto, 'woocommerce', c)).toBe(false);
    });
});
