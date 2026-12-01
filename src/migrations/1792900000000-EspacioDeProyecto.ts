import { MigrationInterface, QueryRunner } from "typeorm";

/** El espacio de un proyecto: tablón de mensajes con respuestas y documentos (enlaces). */
export class EspacioDeProyecto1792900000000 implements MigrationInterface {
    name = 'EspacioDeProyecto1792900000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('CREATE TABLE "strategy_posts" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "side" character varying(10) NOT NULL, "title" character varying(160), "body" text NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "storeId" uuid NOT NULL, "projectId" uuid NOT NULL, "parentId" uuid, "authorId" uuid, CONSTRAINT "PK_strategy_posts" PRIMARY KEY ("id"))');
        await queryRunner.query('CREATE INDEX "IDX_strategy_posts_project" ON "strategy_posts" ("projectId", "createdAt")');
        await queryRunner.query('ALTER TABLE "strategy_posts" ADD CONSTRAINT "FK_strategy_posts_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE NO ACTION');
        await queryRunner.query('ALTER TABLE "strategy_posts" ADD CONSTRAINT "FK_strategy_posts_project" FOREIGN KEY ("projectId") REFERENCES "strategy_projects"("id") ON DELETE CASCADE ON UPDATE NO ACTION');
        await queryRunner.query('ALTER TABLE "strategy_posts" ADD CONSTRAINT "FK_strategy_posts_parent" FOREIGN KEY ("parentId") REFERENCES "strategy_posts"("id") ON DELETE CASCADE ON UPDATE NO ACTION');
        await queryRunner.query('ALTER TABLE "strategy_posts" ADD CONSTRAINT "FK_strategy_posts_author" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION');

        await queryRunner.query('CREATE TABLE "strategy_documents" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "side" character varying(10) NOT NULL, "title" character varying(160) NOT NULL, "url" character varying(500) NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "storeId" uuid NOT NULL, "projectId" uuid NOT NULL, "addedById" uuid, CONSTRAINT "PK_strategy_documents" PRIMARY KEY ("id"))');
        await queryRunner.query('CREATE INDEX "IDX_strategy_documents_project" ON "strategy_documents" ("projectId", "createdAt")');
        await queryRunner.query('ALTER TABLE "strategy_documents" ADD CONSTRAINT "FK_strategy_documents_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE NO ACTION');
        await queryRunner.query('ALTER TABLE "strategy_documents" ADD CONSTRAINT "FK_strategy_documents_project" FOREIGN KEY ("projectId") REFERENCES "strategy_projects"("id") ON DELETE CASCADE ON UPDATE NO ACTION');
        await queryRunner.query('ALTER TABLE "strategy_documents" ADD CONSTRAINT "FK_strategy_documents_added_by" FOREIGN KEY ("addedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION');
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('DROP TABLE "strategy_documents"');
        await queryRunner.query('DROP TABLE "strategy_posts"');
    }
}
