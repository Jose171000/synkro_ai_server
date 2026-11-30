import { MigrationInterface, QueryRunner } from "typeorm";

/** Proyectos de pago único por tienda, y a qué proyecto corresponde cada pago. */
export class ProyectosDePagoUnico1792400000000 implements MigrationInterface {
    name = 'ProyectosDePagoUnico1792400000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "store_projects" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "name" character varying(120) NOT NULL,
            "amount" numeric(12,2) NOT NULL,
            "includesIgv" boolean NOT NULL DEFAULT false,
            "upfrontPercent" numeric(5,2) NOT NULL DEFAULT '100',
            "currency" character varying(5) NOT NULL DEFAULT 'PEN',
            "startDate" date,
            "businessDays" integer NOT NULL DEFAULT '45',
            "dueDate" date,
            "deliveredAt" date,
            "notes" text,
            "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
            "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
            "storeId" uuid NOT NULL,
            CONSTRAINT "PK_store_projects" PRIMARY KEY ("id")
        )`);
        await queryRunner.query(`CREATE INDEX "IDX_store_projects_store" ON "store_projects" ("storeId")`);
        await queryRunner.query(`ALTER TABLE "store_projects" ADD CONSTRAINT "FK_store_projects_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "payments" ADD "projectId" uuid`);
        await queryRunner.query(`ALTER TABLE "payments" ADD CONSTRAINT "FK_payments_project" FOREIGN KEY ("projectId") REFERENCES "store_projects"("id") ON DELETE SET NULL`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "payments" DROP CONSTRAINT "FK_payments_project"`);
        await queryRunner.query(`ALTER TABLE "payments" DROP COLUMN "projectId"`);
        await queryRunner.query(`DROP TABLE "store_projects"`);
    }
}
