import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex } from "tenshi/persistance/MigrationHelpers";

/**
 * , the price of a subscription and its kinds of period (tenshi/entity/Subscription.ts):
 *  - price_id: the price of plan_prices it is on (a used price is never edited);
 *  - expires_at: a prepaid subscription ends there (it does not renew by itself); NULL otherwise;
 *  - expiry_notified_at: when the notice before that end was published (once);
 *  - scheduled_price_id: a change to a cheaper price waiting for the end of the period;
 *  - credit_balance: what is left of a prorated credit (minor units of its price), used on the next charges.
 *
 * Only adds what is missing (it can run again); the existing rows keep NULL / 0.
 */
export class SubscriptionPrices1795478401510 implements MigrationInterface {
    name = "SubscriptionPrices1795478401510";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "subscriptions", "price_id", "int UNSIGNED NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "subscriptions", "expires_at", "datetime NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "subscriptions", "expiry_notified_at", "datetime NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "subscriptions", "scheduled_price_id", "int UNSIGNED NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "subscriptions", "credit_balance", "bigint UNSIGNED NOT NULL DEFAULT '0'");
        await createIndexIfMissing(queryRunner, "subscriptions", "IDX_subscriptions_price", ["price_id"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await hasIndex(queryRunner, "subscriptions", "IDX_subscriptions_price")) {
            await queryRunner.query("DROP INDEX `IDX_subscriptions_price` ON `subscriptions`");
        }
        for (const column of ["credit_balance", "scheduled_price_id", "expiry_notified_at", "expires_at", "price_id"]) {
            await dropColumnIfExists(queryRunner, "subscriptions", column);
        }
    }
}
