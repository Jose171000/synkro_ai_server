import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Una publicación puede verse en varias tiendas a la vez (Intercorp: Plaza Vea, Oechsle, Promart desde un solo Seller Center).
 * Se guarda la dirección pública de cada una: [{ tienda, nombre, url }].
 */
export class EnlacesPublicosDePublicacion1793600000000 implements MigrationInterface {
    name = 'EnlacesPublicosDePublicacion1793600000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE "listing_links" ADD COLUMN IF NOT EXISTS "publicLinks" jsonb');
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE "listing_links" DROP COLUMN IF EXISTS "publicLinks"');
    }
}
