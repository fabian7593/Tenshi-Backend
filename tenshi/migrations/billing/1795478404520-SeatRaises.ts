import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1r (module billing): what the seats need after the first version of per-seat billing.
 *   - subscription_changes.added_seats_until: only for more seats on the same price, which do not move the billing date: until when the charge
 *     pays the added seats (rule 7 of tenshi/billing/Proration.ts). null = any other change.
 *   - plan_intents.quantity: the seats a visitor chose on the price page, kept until the checkout. null = none chosen.
 * Nothing is deleted; it can run again (it checks each column first).
 */
export class SeatRaises1795478404520 implements MigrationInterface {
    name = "SeatRaises1795478404520";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "subscription_changes", "added_seats_until", "datetime NULL");
        await addColumnIfMissing(queryRunner, "plan_intents", "quantity", "int unsigned NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "plan_intents", "quantity");
        await dropColumnIfExists(queryRunner, "subscription_changes", "added_seats_until");
    }
}
