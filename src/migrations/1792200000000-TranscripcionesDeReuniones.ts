import { MigrationInterface, QueryRunner } from "typeorm";

/** Módulo de Gestión, fase 4: la transcripción y el resumen de cada reunión, y de qué reunión salió cada pendiente. */
export class TranscripcionesDeReuniones1792200000000 implements MigrationInterface {
    name = 'TranscripcionesDeReuniones1792200000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "strategy_meetings" ADD "transcriptStatus" character varying(20) NOT NULL DEFAULT 'pendiente'`);
        await queryRunner.query(`ALTER TABLE "strategy_meetings" ADD "transcript" text`);
        await queryRunner.query(`ALTER TABLE "strategy_meetings" ADD "summary" text`);
        await queryRunner.query(`ALTER TABLE "strategy_meetings" ADD "keyPoints" jsonb NOT NULL DEFAULT '[]'`);
        await queryRunner.query(`ALTER TABLE "strategy_meetings" ADD "attempts" integer NOT NULL DEFAULT 0`);
        await queryRunner.query(`ALTER TABLE "strategy_meetings" ADD "lastAttemptAt" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "strategy_tasks" ADD "meetingId" uuid`);
        await queryRunner.query(`ALTER TABLE "strategy_tasks" ADD "quote" text`);
        await queryRunner.query(`ALTER TABLE "strategy_tasks" ADD CONSTRAINT "FK_strategy_tasks_meeting" FOREIGN KEY ("meetingId") REFERENCES "strategy_meetings"("id") ON DELETE SET NULL`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "strategy_tasks" DROP CONSTRAINT "FK_strategy_tasks_meeting"`);
        await queryRunner.query(`ALTER TABLE "strategy_tasks" DROP COLUMN "quote"`);
        await queryRunner.query(`ALTER TABLE "strategy_tasks" DROP COLUMN "meetingId"`);
        for (const c of ['lastAttemptAt', 'attempts', 'keyPoints', 'summary', 'transcript', 'transcriptStatus']) {
            await queryRunner.query(`ALTER TABLE "strategy_meetings" DROP COLUMN "${c}"`);
        }
    }
}
