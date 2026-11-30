import { MigrationInterface, QueryRunner } from "typeorm";

/** Cómo va el envío a Ripley de cada producto de una carga masiva. */
export class RipleyEnCargasMasivas1792300000000 implements MigrationInterface {
    name = 'RipleyEnCargasMasivas1792300000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "bulk_batch_items" ADD "ripleyStatus" character varying`);
        await queryRunner.query(`ALTER TABLE "bulk_batch_items" ADD "ripleyError" text`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "bulk_batch_items" DROP COLUMN "ripleyError"`);
        await queryRunner.query(`ALTER TABLE "bulk_batch_items" DROP COLUMN "ripleyStatus"`);
    }
}
