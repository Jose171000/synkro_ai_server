import { MigrationInterface, QueryRunner } from "typeorm";

/** Tareas de la IA sobre los productos de una tienda: la propuesta con su vista previa, quién la aprobó, lo que pasó y si se deshizo. */
export class TareasDeIa1792700000000 implements MigrationInterface {
    name = 'TareasDeIa1792700000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "strategy_ai_tasks" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "storeId" uuid NOT NULL,
            "createdById" uuid,
            "decidedById" uuid,
            "instruction" text NOT NULL,
            "action" character varying(12) NOT NULL,
            "summary" text NOT NULL,
            "params" jsonb NOT NULL,
            "selector" jsonb NOT NULL,
            "items" jsonb NOT NULL,
            "status" character varying(15) NOT NULL DEFAULT 'propuesta',
            "result" jsonb,
            "undoResult" jsonb,
            "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            "decidedAt" TIMESTAMP WITH TIME ZONE,
            "appliedAt" TIMESTAMP WITH TIME ZONE,
            "undoneAt" TIMESTAMP WITH TIME ZONE,
            CONSTRAINT "PK_strategy_ai_tasks" PRIMARY KEY ("id"),
            CONSTRAINT "FK_strategy_ai_tasks_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE,
            CONSTRAINT "FK_strategy_ai_tasks_created" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL,
            CONSTRAINT "FK_strategy_ai_tasks_decided" FOREIGN KEY ("decidedById") REFERENCES "users"("id") ON DELETE SET NULL
        )`);
        await queryRunner.query(`CREATE INDEX "IDX_strategy_ai_tasks_store" ON "strategy_ai_tasks" ("storeId", "createdAt")`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "strategy_ai_tasks"`);
    }
}
