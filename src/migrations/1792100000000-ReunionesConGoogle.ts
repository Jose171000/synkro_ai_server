import { MigrationInterface, QueryRunner } from "typeorm";

/** Módulo de Gestión, fase 3: la cuenta de Google de la agencia y las reuniones reservadas. */
export class ReunionesConGoogle1792100000000 implements MigrationInterface {
    name = 'ReunionesConGoogle1792100000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "google_accounts" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "email" character varying(200) NOT NULL,
            "refreshToken" text NOT NULL,
            "connectedById" uuid,
            "connectedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            CONSTRAINT "PK_google_accounts" PRIMARY KEY ("id")
        )`);
        await queryRunner.query(`CREATE TABLE "strategy_meetings" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "storeId" uuid NOT NULL,
            "createdById" uuid,
            "reason" character varying(30) NOT NULL,
            "startAt" TIMESTAMP WITH TIME ZONE NOT NULL,
            "endAt" TIMESTAMP WITH TIME ZONE NOT NULL,
            "eventId" character varying(200),
            "meetCode" character varying(40),
            "meetUrl" character varying(300),
            "transcriptionOn" boolean NOT NULL DEFAULT false,
            "status" character varying(15) NOT NULL DEFAULT 'agendada',
            "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            CONSTRAINT "PK_strategy_meetings" PRIMARY KEY ("id"),
            CONSTRAINT "FK_strategy_meetings_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE,
            CONSTRAINT "FK_strategy_meetings_user" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL
        )`);
        await queryRunner.query(`CREATE INDEX "IDX_strategy_meetings_store" ON "strategy_meetings" ("storeId", "startAt")`);
        // Un solo calendario para toda la agencia: la base impide dos reuniones a la misma hora, aunque dos personas reserven a la vez.
        await queryRunner.query(`CREATE UNIQUE INDEX "UQ_strategy_meetings_slot" ON "strategy_meetings" ("startAt") WHERE "status" = 'agendada'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "strategy_meetings"`);
        await queryRunner.query(`DROP TABLE "google_accounts"`);
    }
}
