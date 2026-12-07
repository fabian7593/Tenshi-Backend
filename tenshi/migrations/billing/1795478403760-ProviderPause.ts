import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1n (module billing): subscriptions.provider_paused_at is the moment the provider (Stripe, PayPal) confirmed that it stopped
 * charging a subscription it renews by itself, because the company was suspended (null: it charges as usual). The job that retries the
 * calls to the provider reads it. Nothing is deleted; it can run again (it checks the column first).
 */
export class ProviderPause1795478403760 implements MigrationInterface {
    name = "ProviderPause1795478403760";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "subscriptions", "provider_paused_at", "datetime NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "subscriptions", "provider_paused_at");
    }
}
