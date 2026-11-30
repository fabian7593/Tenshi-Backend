import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The plans and their prices move from PLANS.CATALOG of the configuration to the database
 * (module billing; tenshi/entity/Plan.ts, PlanPrice.ts, PlanLimit.ts, PlanFeature.ts, PlanCredit.ts):
 *  - plans:         the plans of the platform (shared by every organization), unique code;
 *  - plan_prices:   the prices of each plan (recurring, lifetime, prepaid; amounts in minor units);
 *  - plan_limits:   the quotas of each plan (unique plan + metric);
 *  - plan_features: the feature flags each plan includes (unique plan + feature);
 *  - plan_credits: the credits each period gives (unique plan + credit type; used by).
 *
 * The tables are created empty: the start fills them (the sample plans, or a one-time import of an
 * old PLANS.CATALOG, see tenshi/billing/PlanSeeder.ts). It can run again (IF NOT EXISTS).
 */
export class PlansAndPrices1795478401500 implements MigrationInterface {
    name = "PlansAndPrices1795478401500";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `plans` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`code` varchar(50) NOT NULL, " +
            "`name` varchar(150) NOT NULL, " +
            "`description` varchar(500) NULL DEFAULT NULL, " +
            "`is_public` tinyint NOT NULL DEFAULT 1, " +
            "`is_default` tinyint NOT NULL DEFAULT 0, " +
            "`sort_order` int NOT NULL DEFAULT 0, " +
            "`status` varchar(20) NOT NULL DEFAULT 'active', " +
            "`archived_date` datetime NULL DEFAULT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_plans_code` (`code`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `plan_prices` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`plan_id` int UNSIGNED NOT NULL, " +
            "`type` varchar(20) NOT NULL DEFAULT 'recurring', " +
            "`amount` bigint UNSIGNED NOT NULL, " +
            "`currency` char(3) NOT NULL, " +
            "`interval` varchar(10) NULL DEFAULT NULL, " +
            "`interval_count` int UNSIGNED NOT NULL DEFAULT 1, " +
            "`period_count` int UNSIGNED NULL DEFAULT NULL, " +
            "`trial_days` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`provider_price_ids` text NULL, " +
            "`status` varchar(20) NOT NULL DEFAULT 'active', " +
            "`archived_date` datetime NULL DEFAULT NULL, " +
            "`sort_order` int NOT NULL DEFAULT 0, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "INDEX `IDX_plan_prices_plan_status` (`plan_id`, `status`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `plan_limits` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`plan_id` int UNSIGNED NOT NULL, " +
            "`metric` varchar(100) NOT NULL, " +
            "`limit_value` int UNSIGNED NOT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_plan_limits_plan_metric` (`plan_id`, `metric`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `plan_features` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`plan_id` int UNSIGNED NOT NULL, " +
            "`feature` varchar(100) NOT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_plan_features_plan_feature` (`plan_id`, `feature`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `plan_credits` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`plan_id` int UNSIGNED NOT NULL, " +
            "`credit_type` varchar(50) NOT NULL DEFAULT 'ai', " +
            "`credits` bigint UNSIGNED NOT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_plan_credits_plan_type` (`plan_id`, `credit_type`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `plan_credits`");
        await queryRunner.query("DROP TABLE IF EXISTS `plan_features`");
        await queryRunner.query("DROP TABLE IF EXISTS `plan_limits`");
        await queryRunner.query("DROP TABLE IF EXISTS `plan_prices`");
        await queryRunner.query("DROP TABLE IF EXISTS `plans`");
    }
}
