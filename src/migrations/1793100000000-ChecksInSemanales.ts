import { MigrationInterface, QueryRunner } from "typeorm";

/** Check-ins semanales de un proyecto: la pregunta que se repite y lo que contesta cada persona en cada ronda. */
export class ChecksInSemanales1793100000000 implements MigrationInterface {
    name = 'ChecksInSemanales1793100000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('CREATE TABLE "strategy_checkins" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "question" character varying(200) NOT NULL, "weekday" smallint NOT NULL, "lastRound" character varying(10), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "storeId" uuid NOT NULL, "projectId" uuid NOT NULL, "createdById" uuid, CONSTRAINT "PK_strategy_checkins" PRIMARY KEY ("id"))');
        await queryRunner.query('CREATE INDEX "IDX_strategy_checkins_project" ON "strategy_checkins" ("projectId")');
        await queryRunner.query('ALTER TABLE "strategy_checkins" ADD CONSTRAINT "FK_strategy_checkins_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE NO ACTION');
        await queryRunner.query('ALTER TABLE "strategy_checkins" ADD CONSTRAINT "FK_strategy_checkins_project" FOREIGN KEY ("projectId") REFERENCES "strategy_projects"("id") ON DELETE CASCADE ON UPDATE NO ACTION');
        await queryRunner.query('ALTER TABLE "strategy_checkins" ADD CONSTRAINT "FK_strategy_checkins_created_by" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION');

        await queryRunner.query('CREATE TABLE "strategy_checkin_answers" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "side" character varying(10) NOT NULL, "round" character varying(10) NOT NULL, "body" text NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "checkinId" uuid NOT NULL, "authorId" uuid, CONSTRAINT "UQ_strategy_checkin_answers_ronda" UNIQUE ("checkinId", "authorId", "round"), CONSTRAINT "PK_strategy_checkin_answers" PRIMARY KEY ("id"))');
        await queryRunner.query('ALTER TABLE "strategy_checkin_answers" ADD CONSTRAINT "FK_strategy_checkin_answers_checkin" FOREIGN KEY ("checkinId") REFERENCES "strategy_checkins"("id") ON DELETE CASCADE ON UPDATE NO ACTION');
        await queryRunner.query('ALTER TABLE "strategy_checkin_answers" ADD CONSTRAINT "FK_strategy_checkin_answers_author" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION');
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('DROP TABLE "strategy_checkin_answers"');
        await queryRunner.query('DROP TABLE "strategy_checkins"');
    }
}
