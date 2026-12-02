import { MigrationInterface, QueryRunner } from "typeorm";

/** Rechazos de categorías en las que la tienda ya publica: quedan «por decidir» en vez de bloquearse solas. */
export class CategoriasPorDecidirDeFalabella1793400000000 implements MigrationInterface {
    name = 'CategoriasPorDecidirDeFalabella1793400000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE "falabella_blocked_categories" ADD "pendiente" boolean NOT NULL DEFAULT false');
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE "falabella_blocked_categories" DROP COLUMN "pendiente"');
    }
}
