import { MigrationInterface, QueryRunner } from "typeorm";

/** Al eliminar una cuenta, sus pagos y liquidaciones se conservan sin cliente. */
export class PagosSinCuenta1793500000000 implements MigrationInterface {
    name = 'PagosSinCuenta1793500000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE "payments" ALTER COLUMN "clientId" DROP NOT NULL');
        await queryRunner.query('ALTER TABLE "monthly_billings" ALTER COLUMN "clientId" DROP NOT NULL');
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // Solo vuelve atrás si no hay pagos sin cuenta: no se borra dinero registrado para revertir.
        await queryRunner.query('ALTER TABLE "payments" ALTER COLUMN "clientId" SET NOT NULL');
        await queryRunner.query('ALTER TABLE "monthly_billings" ALTER COLUMN "clientId" SET NOT NULL');
    }
}
