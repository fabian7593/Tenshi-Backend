import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex } from "tenshi/persistance/MigrationHelpers";

/**
 * , what a payment sold and for whom:
 *  - payments.price_id: the price of plan_prices it charged (a used price is never edited);
 *  - payments.organization_id: multi-tenant, the organization whose subscription it pays (the
 *    webhooks and the jobs run inside it); NULL in single mode;
 *  - payments.coupon_redemption_id and payments.discount_amount: the coupon applied and how much it
 *    took off (minor units).
 *
 * Only adds what is missing (it can run again); the existing rows keep NULL / 0.
 */
export class PaymentPrices1795478401505 implements MigrationInterface {
    name = "PaymentPrices1795478401505";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "payments", "price_id", "int UNSIGNED NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "payments", "organization_id", "varchar(36) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "payments", "coupon_redemption_id", "int UNSIGNED NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "payments", "discount_amount", "bigint UNSIGNED NOT NULL DEFAULT '0'");
        await createIndexIfMissing(queryRunner, "payments", "IDX_payments_price", ["price_id"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await hasIndex(queryRunner, "payments", "IDX_payments_price")) {
            await queryRunner.query("DROP INDEX `IDX_payments_price` ON `payments`");
        }
        await dropColumnIfExists(queryRunner, "payments", "discount_amount");
        await dropColumnIfExists(queryRunner, "payments", "coupon_redemption_id");
        await dropColumnIfExists(queryRunner, "payments", "organization_id");
        await dropColumnIfExists(queryRunner, "payments", "price_id");
    }
}
