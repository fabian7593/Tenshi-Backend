import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex, quoteIdentifier } from "tenshi/persistance/MigrationHelpers";

/**
 * , who a subscription belongs to, and the records of trials, plan changes, periods and
 * coupons (module billing):
 *  - subscriptions.current_for_user is renamed current_owner (the data stays): it holds the owner
 *    while the subscription is current, the user in single mode and the organization in multi
 *    mode; subscriptions.tenant_id (multi-tenant, the organization; NULL in single);
 *  - usage_counters.user_id is renamed owner_id (the user, or the organization) + tenant_id;
 *  - billing_trials:       one free trial per owner (unique owner_id), ever;
 *  - subscription_changes: every change of plan (upgrade now with proration, downgrade at the end),
 *                          unique per Idempotency-Key;
 *  - subscription_periods: one row per period that started (unique subscription + start): the
 *                          event billing.period_started is published once per period;
 *  - coupons, coupon_redemptions: the discounts and who redeemed them.
 *
 * Idempotent: renames only what still has the old name, creates only what is missing.
 */
export class BillingOwners1795478401520 implements MigrationInterface {
    name = "BillingOwners1795478401520";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        // The owners (a rename keeps every value: in single mode the owner is the user, as before)
        if (await queryRunner.hasColumn("subscriptions", "current_for_user") && !(await queryRunner.hasColumn("subscriptions", "current_owner"))) {
            await queryRunner.query("ALTER TABLE `subscriptions` CHANGE `current_for_user` `current_owner` varchar(100) NULL DEFAULT NULL");
        }
        if (await hasIndex(queryRunner, "subscriptions", "IDX_subscriptions_current_for_user")) {
            await queryRunner.query("ALTER TABLE `subscriptions` RENAME INDEX `IDX_subscriptions_current_for_user` TO `IDX_subscriptions_current_owner`");
        }
        await addColumnIfMissing(queryRunner, "subscriptions", "tenant_id", "varchar(36) NULL DEFAULT NULL");
        await createIndexIfMissing(queryRunner, "subscriptions", "IDX_subscriptions_tenant", ["tenant_id"]);

        if (await queryRunner.hasColumn("usage_counters", "user_id") && !(await queryRunner.hasColumn("usage_counters", "owner_id"))) {
            await queryRunner.query("ALTER TABLE `usage_counters` CHANGE `user_id` `owner_id` varchar(100) NOT NULL");
        }
        if (await hasIndex(queryRunner, "usage_counters", "IDX_usage_counters_user_metric_period")) {
            await queryRunner.query("ALTER TABLE `usage_counters` RENAME INDEX `IDX_usage_counters_user_metric_period` TO `IDX_usage_counters_owner_metric_period`");
        }
        await addColumnIfMissing(queryRunner, "usage_counters", "tenant_id", "varchar(36) NULL DEFAULT NULL");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `billing_trials` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`owner_id` varchar(100) NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`plan_code` varchar(50) NOT NULL, " +
            "`price_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`subscription_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`ends_at` datetime NOT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_billing_trials_owner` (`owner_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `subscription_changes` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`subscription_id` int UNSIGNED NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`owner_id` varchar(100) NOT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`from_price_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`to_price_id` int UNSIGNED NOT NULL, " +
            "`kind` varchar(20) NOT NULL, " +
            "`status` varchar(20) NOT NULL, " +
            "`effective_at` datetime NOT NULL, " +
            "`credit` bigint UNSIGNED NOT NULL DEFAULT '0', " +
            "`charge` bigint UNSIGNED NOT NULL DEFAULT '0', " +
            "`payment_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`idempotency_key` varchar(150) NOT NULL, " +
            "`request_hash` char(64) NULL DEFAULT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_subscription_changes_key` (`idempotency_key`), " +
            "INDEX `IDX_subscription_changes_subscription` (`subscription_id`, `status`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `subscription_periods` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`subscription_id` int UNSIGNED NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`owner_id` varchar(100) NOT NULL, " +
            "`plan_code` varchar(50) NOT NULL, " +
            "`price_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`period_start` datetime NOT NULL, " +
            "`period_end` datetime NOT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_subscription_periods_start` (`subscription_id`, `period_start`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `coupons` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`code` varchar(50) NOT NULL, " +
            "`name` varchar(150) NOT NULL, " +
            "`discount_type` varchar(10) NOT NULL, " +
            "`percent_off` int UNSIGNED NULL DEFAULT NULL, " +
            "`amount_off` bigint UNSIGNED NULL DEFAULT NULL, " +
            "`currency` char(3) NULL DEFAULT NULL, " +
            "`duration` varchar(10) NOT NULL DEFAULT 'once', " +
            "`duration_periods` int UNSIGNED NULL DEFAULT NULL, " +
            "`max_redemptions` int UNSIGNED NULL DEFAULT NULL, " +
            "`redeemed_count` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`max_per_owner` int UNSIGNED NOT NULL DEFAULT 1, " +
            "`expires_at` datetime NULL DEFAULT NULL, " +
            "`applies_to_plans` text NULL, " +
            "`applies_to_prices` text NULL, " +
            "`status` varchar(20) NOT NULL DEFAULT 'active', " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_coupons_code` (`code`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `coupon_redemptions` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`coupon_id` int UNSIGNED NOT NULL, " +
            "`owner_id` varchar(100) NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`uses_left` int UNSIGNED NULL DEFAULT NULL, " +
            "`status` varchar(20) NOT NULL DEFAULT 'active', " +
            "`idempotency_key` varchar(150) NOT NULL, " +
            "`request_hash` char(64) NULL DEFAULT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_coupon_redemptions_key` (`idempotency_key`), " +
            "INDEX `IDX_coupon_redemptions_owner` (`owner_id`, `status`), " +
            "INDEX `IDX_coupon_redemptions_coupon` (`coupon_id`, `owner_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const table of ["coupon_redemptions", "coupons", "subscription_periods", "subscription_changes", "billing_trials"]) {
            await queryRunner.query(`DROP TABLE IF EXISTS ${quoteIdentifier(table)}`);
        }
        await dropColumnIfExists(queryRunner, "usage_counters", "tenant_id");
        if (await hasIndex(queryRunner, "usage_counters", "IDX_usage_counters_owner_metric_period")) {
            await queryRunner.query("ALTER TABLE `usage_counters` RENAME INDEX `IDX_usage_counters_owner_metric_period` TO `IDX_usage_counters_user_metric_period`");
        }
        if (await queryRunner.hasColumn("usage_counters", "owner_id")) {
            await queryRunner.query("ALTER TABLE `usage_counters` CHANGE `owner_id` `user_id` varchar(100) NOT NULL");
        }
        if (await hasIndex(queryRunner, "subscriptions", "IDX_subscriptions_tenant")) {
            await queryRunner.query("DROP INDEX `IDX_subscriptions_tenant` ON `subscriptions`");
        }
        await dropColumnIfExists(queryRunner, "subscriptions", "tenant_id");
        if (await hasIndex(queryRunner, "subscriptions", "IDX_subscriptions_current_owner")) {
            await queryRunner.query("ALTER TABLE `subscriptions` RENAME INDEX `IDX_subscriptions_current_owner` TO `IDX_subscriptions_current_for_user`");
        }
        if (await queryRunner.hasColumn("subscriptions", "current_owner")) {
            await queryRunner.query("ALTER TABLE `subscriptions` CHANGE `current_owner` `current_for_user` varchar(100) NULL DEFAULT NULL");
        }
    }
}
