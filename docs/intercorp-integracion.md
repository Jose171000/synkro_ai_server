# Integración con Intercorp Retail (Seller Center)

> Estado: **fase 0 hecha (2026-12-05)**: se vieron las llamadas del portal con una cuenta real, solo lectura.
> **Fases 1 a 3 programadas (2026-12-05), sin probar contra el portal desde el servidor**: conectar, importar productos y ventas.
> Enviar stock y precio está apagado.

## Lo que ya está hecho (fases 1 a 3)

- Conectar: `POST /sync/intercorp/connect` con `{ email, password, label? }` (permiso `canales.conectar`). Se entra al portal para
  comprobarlo; la contraseña se guarda cifrada en `accessToken`, el correo en `secrets.email`. La cuenta se identifica por el id de
  vendedor (`sellers/status?email=`) y su nombre comercial (`sellers/{id}`); si el usuario no puede leer eso, por el `accountName`.
- El token del portal vive en memoria (`IntercorpApiService`), se renueva solo y, ante un 401, se vuelve a entrar una vez.
- **Sin variantes ni SKU del vendedor:** Intercorp solo tiene el UPC. Cada producto de Intercorp es un producto suelto en Synkro. Al
  importar, el UPC se busca como `aiAttributes.ean` (o `gtin`) de los productos de la tienda y la fila toma ese SKU; si no hay, el UPC
  hace de SKU (enlaza con un producto con ese SKU o crea uno en borrador). El UPC queda guardado como EAN del producto.
- El enlace guarda el id del producto de Intercorp (`externalId`). Las líneas de los pedidos traen ese id, no el UPC: el SKU de Synkro
  se toma del enlace antes de registrar la venta (`skusDeLineasIntercorp`).
- Ventas: consulta periódica de los pedidos creados en los últimos 30 días (el portal no filtra por fecha de cambio) y el historial
  por rango de creación. Estado común según la tabla de abajo; `payment-pending` no se pide.
- **Relacionar antes de importar** (pedido del dueño): «Importar desde Intercorp» abre una ventana con cada producto de Intercorp y su
  producto de Synkro. Synkro sugiere hasta 3 (`relaciones-intercorp.ts`: mismo UPC/EAN/SKU = seguro; mismo código de modelo; palabras
  del nombre; el color separa variantes; el precio desempata) y deja elegidas las seguras (≥ 0,6 y claramente mejores que la segunda;
  un producto de Synkro no se elige para dos). Cada fila: elegir sugerencia, buscar otro SKU, crear nuevo o no importar. Plantilla
  Excel prellenada (`GET/POST /sync/intercorp/relaciones/plantilla`) para hacerlo en masa en la misma ventana. Si queda alguno sin
  decidir, un aviso dice que se creará nuevo y no se sincronizará con ningún producto. La importación recibe `relacionesIntercorp`.
- Front (`your-companion-app`): tarjeta «Intercorp» en Canales, ventana para conectar con correo y contraseña e «Importar desde Intercorp».
- Pruebas: `src/sync/intercorp/intercorp-mapping.spec.ts`.

**Falta:** probar con la cuenta real desde el servidor, el envío de stock y precio (fase 4), publicar (fase 5, a la manera de
Falabella), y que el usuario pueda poner o generar el UPC de un producto antes de publicarlo.

## Qué es técnicamente

Intercorp Retail (Plaza Vea, Oechsle, Cord Oechsle, Promart, Real Plaza Go, InkaFarma) **no publica una API para vendedores**.
El portal `https://sellercenter.intercorpretail.pe/` es una aplicación propia (React con micro-frontends) que habla con su
propio backend por HTTP + JSON. La conexión de Synkro usaría **esas mismas llamadas**, como el vendedor desde el navegador.

* No es VTEX ni Mirakl, aunque los pedidos tienen **forma de pedido VTEX** (`items`, `clientProfileData`, `shippingData`,
  `packageAttachment`, estados `handling`/`invoiced`…), porque por detrás las tiendas son VTEX.
* Una sola cuenta de vendedor publica en varias tiendas a la vez; cada SKU trae su estado por tienda (`marketplaceStatus`).
* Riesgo: Intercorp puede cambiar estas llamadas sin aviso. Hay que detectar los fallos y avisar, no romper en silencio.

## Servidores

| Para qué | Dirección base |
|---|---|
| Acceso (login y renovación) | `https://prd.api.sellercenter.pe/sellercenter` |
| Productos, pedidos, categorías, precios (el principal) | `https://inretail.mysellercenter.com/sellercenter/api/v1` |
| Datos maestros (GraphQL: estados, tiendas, árbol de categorías, especificaciones, marcas) | `https://prd.api.back.mp.sellercenter.pe/master-data/v1/graphql` (y `/v2/graphql`), `https://prd.api.mp.sellercenter.pe/master-data/v1/graphql` |
| Servicios de producto (cargas masivas, PIM) | `https://prd.api.mp.sellercenter.pe/seller-product-service/v1` |
| Pedidos masivos | `https://prd.api.mp.sellercenter.pe/service-sales-order/v1` |
| Reportes (resúmenes) | `https://prd.api.mp.sellercenter.pe/seller-report-service/v1` |
| Liquidaciones | `…/get-payment-service/v1` |
| Subida de imágenes | `https://us-central1-pe-gcp-marketplace-01.cloudfunctions.net/fun-prod-upload-image/v1/image/upload` |

## Acceso

* **Login:** `POST {acceso}/security/v1/login`, cuerpo `{ email, password }`, cabecera `apiKey: <clave fija del portal>` (está en el
  código público del portal). Devuelve `data.accessToken`, `data.refreshToken`, `data.expiresIn`.
* **Sin captcha ni código por SMS/correo** en el login con correo y contraseña. Hay otra opción "Iniciar sesión con Office 365" (Auth0):
  esa no se puede automatizar; si un cliente entra así, tendría que crear un usuario con contraseña.
* **Duración:** el token dura **86 400 s (24 h)**.
* **Renovar:** `POST {acceso}/security/v1/token/refresh`, cuerpo `{ refreshToken }`, misma cabecera `apiKey`. Devuelve token nuevo.
* Todas las demás llamadas: `Authorization: Bearer <accessToken>`. Algunas mandan además `X-Operation-Type` (registro interno de
  Intercorp; parece opcional) y `Accept-Language: es-ES`.
* Un 401 significa sesión vencida: renovar y, si falla, volver a iniciar sesión con la contraseña guardada (cifrada).

**Decisión:** guardar correo + contraseña cifrados (`CredentialsEncryptionService`) y el refresh token; renovar antes de que venza.
Recomendar al cliente un **usuario aparte para Synkro** (el portal permite agregar usuarios a la cuenta), así cambiar su propia
contraseña no rompe la conexión y en los registros de Intercorp se distingue lo que hizo Synkro.

## Llamadas vistas (lectura, probadas)

| Para qué | Llamada | Notas |
|---|---|---|
| Lista de productos | `GET {main}/products?from=0&size=10&sortBy=id&sortOrder=desc&text=&status=&marketplaces=&categoryId=&accountName=&brandId=&fromDate=&toDate=` | paginado con `from`/`size`; devuelve un arreglo |
| Detalle de un producto | `GET {main}/products/{id}` | |
| Resumen de productos | `GET {report}/product` | aprobados, rechazados, pendientes, total, obsoletos |
| Árbol de categorías | `GET {main}/categories/tree` y GraphQL `GetMasterData` (`categoriesTree`) | IDs de texto (p. ej. `O_S34kFl3Ha9HJpS9FtF`) y `namePath` |
| Atributos de una categoría | GraphQL `GetSpecification` | |
| Marcas | GraphQL `GetBrand`; `GET /brands` | |
| Tiendas de Intercorp | GraphQL `GetMasterData` → `ecommerce` | `plazavea`, `oechsle`, `cord_oechsle`, `promart`, `realplaza`, `fp-inkafarma` |
| Lista de pedidos | `GET {main}/orders?from=0&size=10&sortOrder=desc&sortBy=creationDate&text=&status=&marketplaces=&accountName=&tags=&fromDate=AAAA-MM-DD&toDate=AAAA-MM-DD&mustNotHaveStatus=payment-pending&paymentProof=` | **por defecto solo 30 días**: hay que pasar el rango |
| Estados de pedido | GraphQL `GetOrderStatus` | código + nombre en español |
| Resumen del mes | `GET {report}/order/monthly-report?email=…` | |

### Producto (lo que trae)

`id`, `name`, `description` (HTML), `brand {id,name}`, `category {id,name,namePath}`, `accountName` (el vendedor),
`marketplaces[]`, `status`, `productSpecifications[]` (atributos: `name`, `isRequired`, tipo `Combo/Radio/Texto/Número`, valores) y
`skus[]` con: `id`, `skuName`, `upc` (EAN), `images[].imageUrl`, `skuSpecifications[]` (variantes), `status`,
`inventory {totalQuantity, reservedQuantity}`, `price {listPrice, price, priceValidFrom, priceValidUntil}`,
`dimension {height, length, width, weight}` (peso en gramos) y `marketplaceStatus[]` (aprobado o no **por tienda**).

**No hay un "SKU del vendedor" aparte:** el ID del SKU lo pone Intercorp. Para enlazar con Synkro sirven el `upc` (EAN) o el nombre;
hay que ver si el vendedor puede poner su propio código en algún campo.

### Pedido (lo que trae)

`id` (p. ej. `v18349623plzv-02`), `creationDate`, `updateDate`, `status`, `value`, `totals[]` (ítems, descuentos, envío),
`items[]` (`id` = SKU, `productId`, `name`, `quantity`, `price`, `commission`), `clientProfileData` (nombre, documento, correo,
teléfono), `shippingData` (dirección, `selectedDeliveryChannel`: despacho o recojo en tienda, `deliveryCompany`, fecha estimada),
`packageAttachment.packages[]` (courier, número de seguimiento, factura, etiqueta PDF), `marketplace` (en qué tienda se vendió),
`updateHistory[]` (cada cambio de estado con fecha) y `paymentMethod`.

Estados vistos: `payment-pending` → `ready-for-handling` → `handling` (Para envío) → `invoiced` (Enviada) → `delivered`
(Entregada) / `pending-withdrawal` → `retired` (retirado en tienda); además `canceled`, `in-annulment`, `in-return`.

Traducción al estado común de Synkro: `ready-for-handling`/`handling` → pendiente; `invoiced` → enviado;
`delivered`/`pending-withdrawal`/`retired` → entregado; `canceled`/`in-annulment` → cancelado; `in-return` → devuelto.
`payment-pending` se ignora (el portal también lo oculta).

## Llamadas de escritura (leídas del código, **no probadas**)

| Para qué | Llamada |
|---|---|
| Crear producto | `POST {main}/products` (JSON con la misma forma que el detalle) |
| Editar producto | `PUT {main}/products` y `PUT {main}/products/{id}` |
| Cambiar precio de un SKU | `PUT {main}/sku/{skuId}/prices` |
| Stock | **Por confirmar.** Solo se vio la carga masiva por archivo (`GET …/massive/inventories/file-template`, `POST {product-service}/product-inventory/process-file`). Puede que también vaya dentro de la edición del producto. |
| Precios masivos | `POST {product-service}/product-price/process-file` |
| Subir imagen | `POST …/v1/image/upload` (con un token fijo del portal) |
| Borrar SKU/producto | `/sku/delete`, `/skus/delete`, `/products/delete` |
| Empezar a preparar un pedido | `POST {main}/orders/{id}/start-handling` |
| Facturar / despachar | `POST {main}/orders/{id}/invoice` (JSON de factura) |
| Confirmar entrega | `PUT {main}/orders/{id}/invoice/{factura}/tracking` |
| Evidencias de entrega | `{main}/orders/{id}/invoice/{factura}/documents` |
| Promociones | `/product-promotion`, `/product-promotion/validate`, `/product-promotion/save` |

Cada una se prueba con un producto o pedido de prueba y **con el OK del dueño**, antes de usarla en Synkro.

## Plan (mismo molde que Ripley)

`MarketplaceConnection` con `marketplace = 'intercorp'`, credenciales cifradas, hasta 3 cuentas por tienda y los permisos de siempre.

1. **Conectar**: correo + contraseña → login → se guarda cifrado; renovación automática del token. Solo lectura.
2. **Importar productos** (lista paginada) con descripción, marca, atributos, medidas, categoría, fotos y variantes; enlazar por EAN.
3. **Ventas**: consultar `/orders` cada 5 min por fecha de actualización, guardar en `marketplace_orders`, traducir estados,
   descontar stock y avisar. Idempotente.
4. **Precio y stock hacia Intercorp**: apagado (`INTERCORP_PUSH_ENABLED`) hasta probar con un producto real.
5. **Publicar productos nuevos**: categoría y atributos con la IA (árbol + `GetSpecification`), subir imágenes, `POST /products`.
6. **Pedidos**: preparar, facturar y confirmar entrega desde Synkro, si el cliente lo quiere.

Las fases 1 a 3 son de solo lectura.

## Preguntas abiertas

1. ¿El dueño o los clientes entran con Office 365? (Esa forma no se puede automatizar.)
2. ¿Revisaste el contrato de vendedor por si prohíbe el acceso automatizado?
3. ¿Cómo cambia hoy el stock el vendedor: uno por uno en el portal o por Excel?
4. ¿Hay un producto de prueba en la cuenta para probar precio y stock?

## Crear productos (reconocimiento 2026-12-05, solo lectura)

Leído del código del portal y probado solo con consultas de lectura. **Ninguna escritura se ha probado todavía.**

### Consultas (probadas)

| Para qué | Llamada |
|---|---|
| Árbol de categorías (1.431 KB; 4.652 hojas, 1.373 activas) | `GET {main}/categories/tree` |
| Tiendas donde se puede vender una categoría | `GET https://prd.api.back.mp.sellercenter.pe/master-data/v1/ecommerce/by-category/{categoryId}` → `data[]` con `accountName`, `idSumma`, `nameSumma`, `code` |
| Atributos de una categoría | `GET …/master-data/v1/specifications?sortOrder=asc&sortBy=id&isActive=true&size=100&from=0&categoryId={id}&isStockKeepingUnit=false` → `data.list[]` (`id`, `name`, `isRequired`, `specificationFieldType.fieldTypeName` = Combo/Radio/Texto/Número, `specificationFieldValues[]`) |
| Atributos de variante | igual con `isStockKeepingUnit=true` (audífonos: ninguno) |
| Marcas | `GET {main}/brands?from=0&size=20&sortBy=name&sortOrder=asc&isActive=true&text=…` |

Ejemplo (audífonos bluetooth): 24 atributos, obligatorios Compatibilidad, Tipo de producto (2.437 valores), Color (245), Resistente al agua,
Alto, Ancho, Largo, Garantía, Modelo, Inalámbrico, Potencia RMS, Tipo de audífonos.

### Crear (sin probar)

`POST https://prd.api.back.mp.sellercenter.pe/seller-product-service/v2/products` (Bearer, `Accept-Language: es-ES`), cuerpo:

```json
{
  "accountName": "<CUENTA>", "id": null, "name": "...", "description": "<html>",
  "brand": { "id": "...", "name": "...", "isActive": true },
  "category": { "id": "...", "name": "...", "namePath": "..." },
  "marketplaces": [{ "id": "<idSumma>", "name": "<nameSumma>", "code": "...", "accountName": "..." }],
  "productSpecifications": [{ "id", "name", "categoryIds", "description", "defaultValue", "isActive", "isStockKeepingUnit", "isRequired",
                              "specificationFieldType", "specificationFieldValues": [{ "fieldValueId", "value", "isActive" }] }],
  "skus": [{ "id": null, "productId": null, "skuName": "...", "upc": "...",
             "price": { "listPrice": 0, "price": null, "priceValidFrom": null, "priceValidUntil": null },
             "dimension": { "height": 0, "length": 0, "weight": 0, "width": 0, "cubicWeight": "0" },
             "images": [{ "imageUrl": "..." }], "inventory": { "totalQuantity": 0 }, "skuSpecifications": [] }]
}
```

Fotos: el portal revisa cada imagen (`POST https://prod-mkp-svc-image-process-unpwnipixq-uc.a.run.app/api/base64`: fondo blanco,
logos de la competencia…) y la sube a `POST https://us-central1-pe-gcp-marketplace-01.cloudfunctions.net/fun-prod-upload-image/v1/image/upload`
(token fijo del portal) con `{ base64data, image, file, fileSize, id, name, errorCode }`; la URL que devuelve va en `images[].imageUrl`.

Stock de un SKU (visto ahora): `PUT {main}/sku/inventories/{skuId}` con `{ totalQuantity }`. Precio: `PUT {main}/sku/{skuId}/prices`.

### Código de barras / UPC (2026-12-09)

- `src/products/upc.ts`: se guarda en `aiAttributes.ean` con su origen en `ean_origen` (usuario, foto, texto, importado, generado).
  Se busca para TODOS los productos al crear o regenerar con IA (`applyAiContent`), como el SKU: el leído en las fotos
  (`vision.barcode`, solo con dígito de control GS1 válido) o el escrito en sus textos (mismo control; gana el precedido de
  EAN/UPC/código de barras). Solo se muestra cuando el producto va a Intercorp.
- Único por tienda (EAN o GTIN): la vista previa lo marca como error y `PUT /sync/intercorp/products/:id/upc` no lo guarda. Vacío = Synkro
  lo busca o lo crea.
- Los que crea Synkro: `29` + secuencia global `upc_interno_seq` + dígito de control. El prefijo 2 es el rango que GS1 reserva para uso
  interno: ningún producto real del mundo lo usa. Se crea al publicar; si Intercorp lo rechazara por repetido, se reintenta una vez.

### Envío de stock (2026-12-06), sin probar con la cuenta real

- `IntercorpApiService.setInventory`: lee `GET {main}/products/{externalId}` (tiene que ser el producto enlazado y tener un solo SKU) y
  escribe `PUT {main}/sku/inventories/{skuId}` con `{ totalQuantity: stock de Synkro + reservedQuantity }`. Lo reservado son pedidos en
  curso que Synkro ya descontó; sin sumarlo se restarían dos veces.
- Encendido para todos los productos enlazados (decisión del usuario, 2026-12-08). Se apaga con `INTERCORP_PUSH_ENABLED=false` o se limita con `INTERCORP_PUSH_SKUS`.
- Un cambio solo de precio o descuento no sale hacia Intercorp (el precio todavía no se envía).

### Hecho (2026-12-05), sin probar el envío real

- **Categorías:** `IntercorpCategoryImportService` guarda las 1.373 categorías activas con vector (`POST /categories/intercorp/import`,
  y solo la primera vez que la IA las necesita). Los atributos de cada categoría se piden a Intercorp al usarla y se guardan 30 días
  (`ChannelAttributesService.consultarAlCanal`, rama `intercorp`).
- **Categoría (2026-12-06):** igual que Falabella y Ripley: 8 candidatas por vectores, la IA elige, una segunda consulta la verifica
  (`elegirCategoriaVerificada`) y, si ninguna encaja, busca 12 más por vectores con las palabras que propone la IA. Si ninguna convence
  no se asigna. Si a algunas categorías les falta el vector (importación cortada), se completan en segundo plano.
- **Atributos guardados (2026-12-06):** `IntercorpAtributosService` guarda cada categoría usada en `marketplace_categories.channelData`
  (atributos con sus valores e ids, tiendas donde se vende, huella y hora de revisión). Lo guardado se usa al instante (IA y vista previa);
  si la última revisión tiene más de 10 minutos, se compara con Intercorp en segundo plano y solo se actualiza si la huella cambió. Solo
  la primera vez de una categoría se espera la consulta. Las marcas encontradas se recuerdan un día.
- **Listas largas:** como Ripley, cada lista cerrada lleva `listCode: intercorp:<id>`; la IA recibe la lista completa (hasta 300) o los
  40 valores más parecidos al producto, y lo que escribe se lleva al valor exacto de la lista completa (`ajustarAtributosDeRipley`).
- **IA:** reglas propias (`marketplace.constants.ts`: título en tipo título, color al final, «GENÉRICO»); la descripción es la ficha
  HTML general (`descriptionHtml`). Se guarda en `aiAttributes.intercorp` (name, brand), `aiAttributes.intercorp_attributes` y
  `marketplaceIds.intercorp_category_id`. «Preparar para Intercorp»: `POST /products/:id/prepare-intercorp`.
- **Publicar:** `GET /sync/intercorp/products/:id/publish-preview` (no envía nada) y `POST /sync/intercorp/products/:id/publish`
  (`confirmar: true`). Exige `INTERCORP_PUBLISH_ENABLED=true` en el servidor. UPC = EAN del producto; si no tiene, se genera un EAN-13
  interno (empieza con la fecha) y queda guardado como su EAN. La marca tiene que existir en Intercorp. Sube las fotos y crea el
  producto; el enlace queda «en proceso» con el id que devuelva Intercorp.
- **Front:** Intercorp en «IA para Productos» y en «Publicar en marketplaces» (vista previa, «Preparar con IA» y envío directo).

**Sin probar:** la respuesta exacta de la subida de fotos (de dónde sale la URL) y la del alta del producto (qué id devuelve). El primer
envío real es de prueba, con un solo producto.
