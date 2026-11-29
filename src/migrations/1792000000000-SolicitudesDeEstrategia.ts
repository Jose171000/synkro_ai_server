import { MigrationInterface, QueryRunner } from "typeorm";

/** Módulo de Gestión, fase 2: las solicitudes que el cliente manda a la agencia. */
export class SolicitudesDeEstrategia1792000000000 implements MigrationInterface {
    name = 'SolicitudesDeEstrategia1792000000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "strategy_requests" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "storeId" uuid NOT NULL,
            "createdById" uuid,
            "type" character varying(30) NOT NULL,
            "title" character varying(160) NOT NULL,
            "description" text NOT NULL,
            "urgency" character varying(10) NOT NULL DEFAULT 'normal',
            "status" character varying(15) NOT NULL DEFAULT 'recibida',
            "response" text,
            "taskId" uuid,
            "closedAt" TIMESTAMP WITH TIME ZONE,
            "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            CONSTRAINT "PK_strategy_requests" PRIMARY KEY ("id"),
            CONSTRAINT "FK_strategy_requests_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE,
            CONSTRAINT "FK_strategy_requests_user" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL,
            CONSTRAINT "FK_strategy_requests_task" FOREIGN KEY ("taskId") REFERENCES "strategy_tasks"("id") ON DELETE SET NULL
        )`);
        await queryRunner.query(`CREATE INDEX "IDX_strategy_requests_store" ON "strategy_requests" ("storeId", "createdAt")`);
        await queryRunner.query(`CREATE INDEX "IDX_strategy_requests_task" ON "strategy_requests" ("taskId")`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "strategy_requests"`);
    }
}
