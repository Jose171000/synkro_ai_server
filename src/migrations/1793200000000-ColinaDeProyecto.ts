import { MigrationInterface, QueryRunner } from "typeorm";

/** El gráfico de colina de un proyecto: partes del trabajo y en qué momento va cada una. */
export class ColinaDeProyecto1793200000000 implements MigrationInterface {
    name = 'ColinaDeProyecto1793200000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('CREATE TABLE "strategy_hill_points" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "label" character varying(60) NOT NULL, "position" smallint NOT NULL, "sort" smallint NOT NULL DEFAULT 0, "storeId" uuid NOT NULL, "projectId" uuid NOT NULL, CONSTRAINT "PK_strategy_hill_points" PRIMARY KEY ("id"))');
        await queryRunner.query('CREATE INDEX "IDX_strategy_hill_points_project" ON "strategy_hill_points" ("projectId")');
        await queryRunner.query('ALTER TABLE "strategy_hill_points" ADD CONSTRAINT "FK_strategy_hill_points_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE NO ACTION');
        await queryRunner.query('ALTER TABLE "strategy_hill_points" ADD CONSTRAINT "FK_strategy_hill_points_project" FOREIGN KEY ("projectId") REFERENCES "strategy_projects"("id") ON DELETE CASCADE ON UPDATE NO ACTION');
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('DROP TABLE "strategy_hill_points"');
    }
}
