import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Billing paused while a company is suspended (module billing): subscriptions.paused_at is the moment the pause started (null: the
 * subscription runs). Nothing is deleted; every existing subscription keeps running. It can run again (it checks the column first).
 */
export class SubscriptionPause1795478403710 implements MigrationInterface {
    name = "SubscriptionPause1795478403710";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "subscriptions", "paused_at", "datetime NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "subscriptions", "paused_at");
    }
}
