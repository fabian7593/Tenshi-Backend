import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The module billing: the subscriptions to the plans and the quotas used
 * (tenshi/entity/Subscription.ts and UsageCounter.ts):
 *  - subscriptions:  one current subscription per user (unique current_for_user);
 *  - usage_counters: the quotas used per user, metric and period.
 *
 * It can run again on a database that already has them (IF NOT EXISTS).
 */
export class Subscriptions1795478400810 implements MigrationInterface {
    name = "Subscriptions1795478400810";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `subscriptions` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`plan_code` varchar(50) NOT NULL, " +
            "`status` varchar(20) NOT NULL, " +
            "`current_for_user` varchar(100) NULL, " +
            "`current_period_start` datetime NOT NULL, " +
            "`current_period_end` datetime NOT NULL, " +
            "`cancel_at_period_end` tinyint NOT NULL DEFAULT '0', " +
            "`canceled_at` datetime NULL, " +
            "`past_due_since` datetime NULL, " +
            "`ended_at` datetime NULL, " +
            "`provider` varchar(30) NULL, " +
            "`provider_subscription_id` varchar(255) NULL, " +
            "`payment_method_ref` varchar(255) NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_subscriptions_current_for_user` (`current_for_user`), " +
            "INDEX `IDX_subscriptions_user` (`user_id`), " +
            "INDEX `IDX_subscriptions_status_period_end` (`status`, `current_period_end`), " +
            "INDEX `IDX_subscriptions_provider` (`provider`, `provider_subscription_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `usage_counters` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`metric` varchar(100) NOT NULL, " +
            "`period_key` varchar(20) NOT NULL, " +
            "`count` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_usage_counters_user_metric_period` (`user_id`, `metric`, `period_key`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `usage_counters`");
        await queryRunner.query("DROP TABLE IF EXISTS `subscriptions`");
    }
}
