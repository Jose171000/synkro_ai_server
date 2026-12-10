import { MigrationInterface, QueryRunner } from 'typeorm';

/** Números para los códigos de barras que crea Synkro (29 + número + dígito de control): una sola secuencia para todas las tiendas. */
export class SecuenciaDeUpcInterno1793800000000 implements MigrationInterface {
    name = 'SecuenciaDeUpcInterno1793800000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE SEQUENCE IF NOT EXISTS "upc_interno_seq" START 1`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP SEQUENCE IF EXISTS "upc_interno_seq"`);
    }
}
