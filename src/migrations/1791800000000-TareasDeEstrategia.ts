import { MigrationInterface, QueryRunner } from "typeorm";

/** Módulo de Gestión, fase 1 (primera parte): las tareas de cada tienda gestionada. */
export class TareasDeEstrategia1791800000000 implements MigrationInterface {
    name = 'TareasDeEstrategia1791800000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "strategy_tasks" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "storeId" uuid NOT NULL,
            "title" character varying(160) NOT NULL,
            "description" text,
            "internalNote" text,
            "status" character varying(20) NOT NULL DEFAULT 'por_hacer',
            "side" character varying(10) NOT NULL DEFAULT 'synkro',
            "assigneeId" uuid,
            "executor" character varying(10) NOT NULL DEFAULT 'persona',
            "origin" character varying(10) NOT NULL DEFAULT 'manual',
            "dueDate" date,
            "visibleToClient" boolean NOT NULL DEFAULT true,
            "needsConfirmation" boolean NOT NULL DEFAULT false,
            "reviewComment" text,
            "reviewedById" uuid,
            "reviewedAt" TIMESTAMP WITH TIME ZONE,
            "completedAt" TIMESTAMP WITH TIME ZONE,
            "createdById" uuid,
            "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            CONSTRAINT "PK_strategy_tasks" PRIMARY KEY ("id"),
            CONSTRAINT "FK_strategy_tasks_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE,
            CONSTRAINT "FK_strategy_tasks_assignee" FOREIGN KEY ("assigneeId") REFERENCES "users"("id") ON DELETE SET NULL
        )`);
        await queryRunner.query(`CREATE INDEX "IDX_strategy_tasks_store" ON "strategy_tasks" ("storeId", "status")`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "strategy_tasks"`);
    }
}
