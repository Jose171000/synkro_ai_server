import { MigrationInterface, QueryRunner } from "typeorm";

/** Un documento del proyecto puede ser un archivo guardado aquí (PDF, Excel, Word, imagen) además de un enlace. */
export class ArchivosEnDocumentos1793000000000 implements MigrationInterface {
    name = 'ArchivosEnDocumentos1793000000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE "strategy_documents" ALTER COLUMN "url" DROP NOT NULL');
        await queryRunner.query('ALTER TABLE "strategy_documents" ADD "fileName" character varying(200)');
        await queryRunner.query('ALTER TABLE "strategy_documents" ADD "mimeType" character varying(100)');
        await queryRunner.query('ALTER TABLE "strategy_documents" ADD "size" integer');
        await queryRunner.query('ALTER TABLE "strategy_documents" ADD "content" bytea');
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('DELETE FROM "strategy_documents" WHERE "url" IS NULL');
        await queryRunner.query('ALTER TABLE "strategy_documents" DROP COLUMN "content"');
        await queryRunner.query('ALTER TABLE "strategy_documents" DROP COLUMN "size"');
        await queryRunner.query('ALTER TABLE "strategy_documents" DROP COLUMN "mimeType"');
        await queryRunner.query('ALTER TABLE "strategy_documents" DROP COLUMN "fileName"');
        await queryRunner.query('ALTER TABLE "strategy_documents" ALTER COLUMN "url" SET NOT NULL');
    }
}
