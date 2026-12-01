import { MigrationInterface, QueryRunner } from "typeorm";

/** Una reunión guarda con quién del equipo se quiso reunir, la tarea relacionada y lo que se quiere tratar. */
export class OpcionesDeReserva1792800000000 implements MigrationInterface {
    name = 'OpcionesDeReserva1792800000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE "strategy_meetings" ADD "withUserId" uuid');
        await queryRunner.query('ALTER TABLE "strategy_meetings" ADD "taskId" uuid');
        await queryRunner.query('ALTER TABLE "strategy_meetings" ADD "topic" character varying(300)');
        await queryRunner.query('ALTER TABLE "strategy_meetings" ADD CONSTRAINT "FK_strategy_meetings_with_user" FOREIGN KEY ("withUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION');
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE "strategy_meetings" DROP CONSTRAINT "FK_strategy_meetings_with_user"');
        await queryRunner.query('ALTER TABLE "strategy_meetings" DROP COLUMN "topic"');
        await queryRunner.query('ALTER TABLE "strategy_meetings" DROP COLUMN "taskId"');
        await queryRunner.query('ALTER TABLE "strategy_meetings" DROP COLUMN "withUserId"');
    }
}
