import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * El cliente puede escribir su objetivo: queda como propuesta hasta que la agencia la aprueba. Los resultados clave pueden medirse
 * solos (ventas, pedidos, canales, productos publicados) y ese detalle va dentro del propio resultado, sin columnas nuevas.
 */
export class ObjetivoConPropuesta1792500000000 implements MigrationInterface {
    name = 'ObjetivoConPropuesta1792500000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "strategy_objectives" ADD "proposal" jsonb`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "strategy_objectives" DROP COLUMN "proposal"`);
    }
}
