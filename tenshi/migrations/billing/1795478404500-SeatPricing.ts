import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1r (module billing): per-seat billing. A price can be per person (plan_prices.per_seat) and the subscription says how many seats the
 * company has (tenshi/billing/SeatPricing.ts).
 *   - plan_prices.per_seat: 1 when the amount is of one seat. Every price of before is 0 and is charged exactly as it was.
 *   - subscriptions.quantity, scheduled_quantity: the seats now, and the ones of the change that waits for the end of the period.
 *   - subscription_changes.from_quantity, to_quantity: the seats before and after a change.
 *   - subscription_periods.quantity: the seats of each period (the credit of a change is price x seats of the period in course).
 * null in all of them = not sold by seat. Nothing is deleted; it can run again (it checks each column first).
 */
export class SeatPricing1795478404500 implements MigrationInterface {
    name = "SeatPricing1795478404500";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "plan_prices", "per_seat", "tinyint NOT NULL DEFAULT 0");
        await addColumnIfMissing(queryRunner, "subscriptions", "quantity", "int unsigned NULL");
        await addColumnIfMissing(queryRunner, "subscriptions", "scheduled_quantity", "int unsigned NULL");
        await addColumnIfMissing(queryRunner, "subscription_changes", "from_quantity", "int unsigned NULL");
        await addColumnIfMissing(queryRunner, "subscription_changes", "to_quantity", "int unsigned NULL");
        await addColumnIfMissing(queryRunner, "subscription_periods", "quantity", "int unsigned NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "subscription_periods", "quantity");
        await dropColumnIfExists(queryRunner, "subscription_changes", "to_quantity");
        await dropColumnIfExists(queryRunner, "subscription_changes", "from_quantity");
        await dropColumnIfExists(queryRunner, "subscriptions", "scheduled_quantity");
        await dropColumnIfExists(queryRunner, "subscriptions", "quantity");
        await dropColumnIfExists(queryRunner, "plan_prices", "per_seat");
    }
}
