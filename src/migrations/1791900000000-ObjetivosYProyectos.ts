import { MigrationInterface, QueryRunner } from "typeorm";

/** Módulo de Gestión, fase 1: objetivo de cada tienda con sus resultados clave, proyectos, y a qué proyecto pertenece un pendiente. */
export class ObjetivosYProyectos1791900000000 implements MigrationInterface {
    name = 'ObjetivosYProyectos1791900000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "strategy_objectives" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "storeId" uuid NOT NULL,
            "title" character varying(200) NOT NULL,
            "dueDate" date,
            "results" jsonb NOT NULL DEFAULT '[]',
            "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            CONSTRAINT "PK_strategy_objectives" PRIMARY KEY ("id"),
            CONSTRAINT "UQ_strategy_objectives_store" UNIQUE ("storeId"),
            CONSTRAINT "FK_strategy_objectives_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE
        )`);
        await queryRunner.query(`CREATE TABLE "strategy_projects" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "storeId" uuid NOT NULL,
            "name" character varying(160) NOT NULL,
            "ownerId" uuid,
            "startDate" date,
            "endDate" date,
            "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            CONSTRAINT "PK_strategy_projects" PRIMARY KEY ("id"),
            CONSTRAINT "FK_strategy_projects_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE,
            CONSTRAINT "FK_strategy_projects_owner" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE SET NULL
        )`);
        await queryRunner.query(`CREATE INDEX "IDX_strategy_projects_store" ON "strategy_projects" ("storeId")`);
        await queryRunner.query(`ALTER TABLE "strategy_tasks" ADD "projectId" uuid`);
        await queryRunner.query(`ALTER TABLE "strategy_tasks" ADD CONSTRAINT "FK_strategy_tasks_project" FOREIGN KEY ("projectId") REFERENCES "strategy_projects"("id") ON DELETE SET NULL`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "strategy_tasks" DROP CONSTRAINT "FK_strategy_tasks_project"`);
        await queryRunner.query(`ALTER TABLE "strategy_tasks" DROP COLUMN "projectId"`);
        await queryRunner.query(`DROP TABLE "strategy_projects"`);
        await queryRunner.query(`DROP TABLE "strategy_objectives"`);
    }
}
