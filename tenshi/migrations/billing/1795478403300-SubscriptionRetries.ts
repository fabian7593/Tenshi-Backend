import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * B9 (module billing): the retries of a failed renewal charge (renewal_attempts) and the notice before the end of a free
 * trial (trial_notified_at, once). Nothing is deleted; the rows that exist start with 0 retries and no notice sent. It can
 * run again (it checks each column first).
 */
export class SubscriptionRetries1795478403300 implements MigrationInterface {
    name = "SubscriptionRetries1795478403300";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "subscriptions", "renewal_attempts", "int UNSIGNED NOT NULL DEFAULT 0");
        await addColumnIfMissing(queryRunner, "subscriptions", "trial_notified_at", "datetime NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "subscriptions", "trial_notified_at");
        await dropColumnIfExists(queryRunner, "subscriptions", "renewal_attempts");
    }
}
