import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1p.2 (module billing): complimentary plans (the "comped" plans of Chargebee and Recurly, a coupon of 100 % in Stripe).
 *   - subscriptions.complimentary: 1 when the platform gave the plan (POST /subscriptions). A complimentary subscription is never
 *     charged, never becomes past_due, never gets a notice to pay and is not in the revenue metrics. The rows of before are 0.
 * Nothing is deleted; it can run again (it checks the column first).
 */
export class SubscriptionComplimentary1795478404200 implements MigrationInterface {
    name = "SubscriptionComplimentary1795478404200";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "subscriptions", "complimentary", "tinyint NOT NULL DEFAULT 0");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "subscriptions", "complimentary");
    }
}
