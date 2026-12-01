import { MigrationInterface, QueryRunner } from "typeorm";

/** Las solicitudes de una tienda gestionada guardan sus datos por tipo (producto, precio, canales, fotos…), los mismos del formulario y del chat con IA. */
export class DatosDeSolicitud1792600000000 implements MigrationInterface {
    name = 'DatosDeSolicitud1792600000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "strategy_requests" ADD "data" jsonb`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "strategy_requests" DROP COLUMN "data"`);
    }
}
