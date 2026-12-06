export const MARKETPLACE_PROMPT_RULES: Record<
    string,
    { instructions: string; jsonStructure: string }
> = {
    amazon: {
        instructions: `
      - REGLAS PARA AMAZON:
        - title: Máximo 200 caracteres. Usa palabras clave SEO relevantes para Amazon.
        - bullet_points: Genera exactamente 5 puntos clave destacando beneficios y usos principales.
        - description: Descripción estructurada, en formato de texto claro y persuasivo.
        - brand: Deduce la marca si es posible, o devuelve "Genérica".
    `,
        jsonStructure: `"amazon": { "title": "string", "bullet_points": ["string", "string", "string", "string", "string"], "description": "string", "brand": "string" }`,
    },
    mercadolibre: {
        instructions: `
      - REGLAS PARA MERCADO LIBRE:
        - title: Máximo 60 caracteres (CRÍTICO: no te pases de 60). Sin palabras clave de relleno.
        - condition: Debe ser exactamente "new" o "used". Asume "new" por defecto.
        - description: Texto plano, enfocado en garantías, envíos y detalles técnicos rápidos.
    `,
        jsonStructure: `"mercadolibre": { "title": "string", "condition": "string", "description": "string" }`,
    },
    falabella: {
        instructions: `
      - REGLAS PARA FALABELLA:
        - name: Entre 20 y 100 caracteres (Falabella baja la calidad de títulos más largos). Empieza por el tipo de producto, luego marca y características
          que lo distingan (modelo, capacidad, talla, color). Sin mayúsculas sostenidas ni signos de
          exclamación: Falabella rechaza los títulos promocionales.
        - description: Mínimo 6 caracteres y máximo 25.000. Admite HTML sencillo (<p>, <ul>, <li>, <b>).
          Describe materiales, medidas, contenido del paquete y usos. Sin datos de contacto, precios
          ni menciones a otras tiendas: son motivo de rechazo en su control de calidad.
        - brand: La marca real del producto. Si no la tiene, exactamente "GENERICO".
        - conditionType: Exactamente uno de: "Nuevo", "Open Box", "Reacondicionado excelente (A)",
          "Reacondicionado detalle estético (B)".
        - model: El modelo del fabricante, o el nombre corto del producto si no hay modelo.
        - productionCountry: País de fabricación si se deduce; si no, déjalo vacío.
    `,
        jsonStructure: `"falabella": { "name": "string", "description": "string", "brand": "string", "conditionType": "string", "model": "string", "productionCountry": "string" }`,
    },
    ripley: {
        instructions: `
      - REGLAS PARA RIPLEY (Mercado Ripley):
        - name: Máximo 125 caracteres, SIEMPRE EN MAYÚSCULAS, sin emojis. Empieza por el tipo de producto y añade lo que lo distingue
          (material, capacidad, uso). Si incluyes género y color, que NO vayan juntos (por ejemplo "MOCHILA DE MUJER ... COLOR NEGRO" está
          bien; "MOCHILA MUJER NEGRO" no). Lo usan los buscadores de Ripley.com.
        - shortDescription: Una o dos frases completas (máximo 180 caracteres contando espacios), texto plano, sin HTML.
        - description: TODO el detalle del producto: materiales, medidas, capacidad, usos y contenido del paquete. Admite HTML sencillo
          (<p>, <ul>, <li>, <b>). Sin datos de contacto, precios ni menciones a otras tiendas. (Si el producto ya tiene su ficha HTML
          general, esa es la que se publica; esta redacción es el respaldo.)
        - brand: La marca real del producto. Si no la tiene, exactamente "GENÉRICO" (con tilde).
    `,
        jsonStructure: `"ripley": { "name": "string", "shortDescription": "string", "description": "string", "brand": "string" }`,
    },
    intercorp: {
        instructions: `
      - REGLAS PARA INTERCORP (Plaza Vea, Oechsle, Promart; un solo Seller Center):
        - name: Máximo 150 caracteres, en tipo título (no todo en mayúsculas), sin emojis. Tipo de producto + marca + modelo + lo que lo
          distingue; si el producto tiene color, va al final tras un guion (" - Negro"). Ejemplo: "Audífonos Gamer Inalámbricos Somostel
          SMS-i550SC Bluetooth 5.3 - Beige".
        - description: TODO el detalle del producto (materiales, medidas, usos, contenido del paquete). Admite HTML. Sin datos de contacto,
          precios ni menciones a otras tiendas. (Se publica la ficha HTML general del producto; esta redacción es el respaldo.)
        - brand: La marca real del producto. Si no la tiene, exactamente "GENÉRICO".
    `,
        jsonStructure: `"intercorp": { "name": "string", "description": "string", "brand": "string" }`,
    },
    shopify: {
        instructions: `
      - REGLAS PARA SHOPIFY:
        - title: Título atractivo para presentar en una tienda propia, amigable para el SEO general.
        - tags: Array de 5 a 10 etiquetas, separadas por comas, relevantes para clasificar en e-commerce (ej. "calzado, running, nike").
        - meta_description: Máximo 160 caracteres, ideal para destacar en resultados de búsqueda de Google.
        - html_description: Descripción completa utilizando formato HTML básico (<b>, <p>, <ul>).
    `,
        jsonStructure: `"shopify": { "title": "string", "tags": ["string"], "meta_description": "string", "html_description": "string" }`,
    },
};
