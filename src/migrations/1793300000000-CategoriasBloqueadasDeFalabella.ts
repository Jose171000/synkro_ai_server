import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Categorías de Falabella que cada tienda no puede usar. Se llena también con lo que Falabella ya rechazó por ese motivo
 * («Provided category is not visible»), para no repetir los mismos intentos fallidos.
 */
export class CategoriasBloqueadasDeFalabella1793300000000 implements MigrationInterface {
    name = 'CategoriasBloqueadasDeFalabella1793300000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('CREATE TABLE "falabella_blocked_categories" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "storeId" uuid NOT NULL, "categoryId" character varying(40) NOT NULL, "path" character varying(400), "reason" character varying(500), "sku" character varying(120), "createdBy" uuid, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_falabella_blocked_store_category" UNIQUE ("storeId", "categoryId"), CONSTRAINT "PK_falabella_blocked_categories" PRIMARY KEY ("id"))');
        await queryRunner.query('ALTER TABLE "falabella_blocked_categories" ADD CONSTRAINT "FK_falabella_blocked_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE NO ACTION');
        await queryRunner.query(`
            INSERT INTO "falabella_blocked_categories" ("storeId", "categoryId", "path", "reason", "sku")
            SELECT DISTINCT ON (p."storeId", COALESCE(NULLIF(p."marketplaceIds"::jsonb ->> 'falabella_category_id', ''), NULLIF(p."aiAttributes"::jsonb ->> 'falabella_category_id', '')))
                   p."storeId",
                   COALESCE(NULLIF(p."marketplaceIds"::jsonb ->> 'falabella_category_id', ''), NULLIF(p."aiAttributes"::jsonb ->> 'falabella_category_id', '')),
                   (SELECT left(c."name", 400) FROM "marketplace_categories" c WHERE c."marketplace" = 'falabella' AND c."categoryId" = COALESCE(NULLIF(p."marketplaceIds"::jsonb ->> 'falabella_category_id', ''), NULLIF(p."aiAttributes"::jsonb ->> 'falabella_category_id', '')) LIMIT 1),
                   'Provided category is not visible (rechazo anterior de Falabella)',
                   left(p."sku", 120)
              FROM "marketplace_feeds" f
             CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(f."errors"::jsonb) = 'array' THEN f."errors"::jsonb ELSE '[]'::jsonb END) e
              JOIN "products" p ON p."sku" = e ->> 'sku'
             WHERE e ->> 'message' ILIKE '%category is not visible%'
               AND p."storeId" IS NOT NULL
               AND COALESCE(NULLIF(p."marketplaceIds"::jsonb ->> 'falabella_category_id', ''), NULLIF(p."aiAttributes"::jsonb ->> 'falabella_category_id', '')) IS NOT NULL
               -- Una categoría con la que la tienda SÍ tiene publicaciones activas no se bloquea: el producto pudo cambiar de categoría después.
               AND NOT EXISTS (
                   SELECT 1 FROM "listing_links" l JOIN "products" q ON q."id" = l."productId"
                    WHERE l."marketplace" = 'falabella' AND l."syncStatus" = 'published' AND q."storeId" = p."storeId"
                      AND COALESCE(NULLIF(q."marketplaceIds"::jsonb ->> 'falabella_category_id', ''), NULLIF(q."aiAttributes"::jsonb ->> 'falabella_category_id', ''))
                        = COALESCE(NULLIF(p."marketplaceIds"::jsonb ->> 'falabella_category_id', ''), NULLIF(p."aiAttributes"::jsonb ->> 'falabella_category_id', ''))
               )
            ON CONFLICT DO NOTHING
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('DROP TABLE "falabella_blocked_categories"');
    }
}
