import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 3.1.3 (module credits): how a wallet pays its AI by itself (tenshi/entity/CreditAutoPay.ts).
 *  - credit_auto_pay: one row per wallet, chosen by its owner: a top-up (buy a pack when the credits are low) or an
 *    overage with a limit (use now, pay later). Nobody has one until they choose it.
 *
 * The table is created empty. It can run again (IF NOT EXISTS).
 */
export class CreditAutoPay1795478404610 implements MigrationInterface {
    name = "CreditAutoPay1795478404610";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `credit_auto_pay` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`wallet_id` int UNSIGNED NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`mode` varchar(10) NOT NULL, " +
            "`is_active` tinyint NOT NULL DEFAULT 1, " +
            "`pack_id` int UNSIGNED NOT NULL, " +
            "`threshold` bigint UNSIGNED NOT NULL DEFAULT 0, " +
            "`max_per_month` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`overage_limit` bigint UNSIGNED NOT NULL DEFAULT 0, " +
            "`owed` bigint UNSIGNED NOT NULL DEFAULT 0, " +
            "`owed_since` char(7) NULL DEFAULT NULL, " +
            "`month` char(7) NULL DEFAULT NULL, " +
            "`charges` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`charge_seq` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`charging_since` datetime NULL DEFAULT NULL, " +
            "`paused_at` datetime NULL DEFAULT NULL, " +
            "`pause_reason` varchar(255) NULL DEFAULT NULL, " +
            "`payer_id` varchar(100) NOT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_credit_auto_pay_wallet` (`wallet_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `credit_auto_pay`");
    }
}
