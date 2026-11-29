import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Módulo de Gestión, fase 0 (docs/modulo-gestion-estrategia.md): qué tiendas gestiona la agencia, quiénes son sus responsables
 * y quién lo cambió. Ninguna tienda queda marcada como gestionada al migrar: eso lo decide un superadmin, tienda por tienda.
 */
export class TiendasGestionadas1791700000000 implements MigrationInterface {
    name = 'TiendasGestionadas1791700000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "stores" ADD "managed" boolean NOT NULL DEFAULT false`);

        await queryRunner.query(`CREATE TABLE "store_assignments" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "storeId" uuid NOT NULL,
            "userId" uuid NOT NULL,
            "area" character varying(60),
            "principal" boolean NOT NULL DEFAULT false,
            "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            CONSTRAINT "PK_store_assignments" PRIMARY KEY ("id"),
            CONSTRAINT "UQ_store_assignment" UNIQUE ("storeId", "userId"),
            CONSTRAINT "FK_store_assignments_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE,
            CONSTRAINT "FK_store_assignments_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE
        )`);
        await queryRunner.query(`CREATE INDEX "IDX_store_assignments_user" ON "store_assignments" ("userId")`);
        // Como mucho un responsable principal por tienda, garantizado por la base.
        await queryRunner.query(`CREATE UNIQUE INDEX "UQ_store_assignments_principal" ON "store_assignments" ("storeId") WHERE "principal"`);

        await queryRunner.query(`CREATE TABLE "store_management_log" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "storeId" uuid NOT NULL,
            "actorId" uuid,
            "action" character varying(40) NOT NULL,
            "targetUserId" uuid,
            "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            CONSTRAINT "PK_store_management_log" PRIMARY KEY ("id"),
            CONSTRAINT "FK_store_management_log_store" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE
        )`);
        await queryRunner.query(`CREATE INDEX "IDX_store_management_log_store" ON "store_management_log" ("storeId", "createdAt")`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "store_management_log"`);
        await queryRunner.query(`DROP TABLE "store_assignments"`);
        await queryRunner.query(`ALTER TABLE "stores" DROP COLUMN "managed"`);
    }
}
