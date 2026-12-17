import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 3.1.27 (module billing): subscriptions.auto_renewal_notified_for, the period end the notice "your plan renews by itself on..." was
 * sent for (a period of 6 months or more, PLANS.AUTO_RENEWAL_NOTICE_DAYS before). A renewal has a new period end, so it needs no reset.
 * It can run again (only what is missing is added).
 */
export class AutoRenewalNotice1795478404830 implements MigrationInterface {
    name = "AutoRenewalNotice1795478404830";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "subscriptions", "auto_renewal_notified_for", "datetime NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "subscriptions", "auto_renewal_notified_for");
    }
}
