import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * The notice to pay the next period (module billing), for an owner that pays each period by hand: two claim columns on subscriptions.
 * Each one holds the current_period_end the notice was sent for, so a notice is sent once per period and a renewal (a new period end)
 * needs no reset: renewal_notified_for is the notice PLANS.RENEWAL_NOTICE_DAYS before the end, renewal_reminded_for the one of the
 * last day. Nothing is deleted; the rows that exist start with no notice sent. It can run again (it checks each column first).
 */
export class RenewalNotices1795478403740 implements MigrationInterface {
    name = "RenewalNotices1795478403740";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "subscriptions", "renewal_notified_for", "datetime NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "subscriptions", "renewal_reminded_for", "datetime NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "subscriptions", "renewal_reminded_for");
        await dropColumnIfExists(queryRunner, "subscriptions", "renewal_notified_for");
    }
}
