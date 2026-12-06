import { MigrationInterface, QueryRunner } from 'typeorm';

/** Lo que el canal pide de cada categoría tal cual (Intercorp: atributos con sus valores e ids, y tiendas), para no volver a pedirlo. */
export class DatosDeCategoriaDelCanal1793700000000 implements MigrationInterface {
    name = 'DatosDeCategoriaDelCanal1793700000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "marketplace_categories" ADD COLUMN IF NOT EXISTS "channelData" jsonb`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "marketplace_categories" DROP COLUMN IF EXISTS "channelData"`);
    }
}
