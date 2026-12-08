import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The charges of 0 (module billing, table subscription_free_charges): a subscription or a renewal that came to 0 (a coupon of 100 %, or
 * the credit of the owner covers it) has no payment row, so it had nothing to answer its Idempotency-Key with. One row per charge, unique
 * per key ("<user>:<key>" for a request, "renewal:<subscription>:<end>" for the job): the same key again answers the first charge and
 * never renews another period. Nothing is deleted; it can run again (IF NOT EXISTS).
 */
export class SubscriptionFreeCharges1795478403770 implements MigrationInterface {
    name = "SubscriptionFreeCharges1795478403770";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `subscription_free_charges` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`subscription_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`owner_id` varchar(100) NOT NULL, " +
            "`user_id` varchar(100) NULL DEFAULT NULL, " +
            "`purpose` varchar(20) NOT NULL, " +
            "`plan_code` varchar(50) NOT NULL, " +
            "`price_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`amount` bigint UNSIGNED NOT NULL DEFAULT '0', " +
            "`discount` bigint UNSIGNED NOT NULL DEFAULT '0', " +
            "`credit` bigint UNSIGNED NOT NULL DEFAULT '0', " +
            "`idempotency_key` varchar(150) NOT NULL, " +
            "`request_hash` char(64) NULL DEFAULT NULL, " +
            "`period_start` datetime NOT NULL, " +
            "`period_end` datetime NOT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_subscription_free_charges_key` (`idempotency_key`), " +
            "INDEX `IDX_subscription_free_charges_subscription` (`subscription_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `subscription_free_charges`");
    }
}
