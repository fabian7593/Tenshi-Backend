import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The credits of the AI (module credits; tenshi/entity/CreditRecords.ts, CreditPack.ts,
 * AiCreditRate.ts):
 *  - credit_wallets:      one wallet per owner (user or organization), unique owner;
 *  - credit_ledger:       every movement, insert only, with a unique idempotency key;
 *  - credit_reservations: what an AI call holds while it runs, with its expiry;
 *  - credit_lots:         where the credits came from and how many are left (expiry, refunds);
 *  - credit_packs:        the packs sold with a one-time payment;
 *  - ai_credit_rates:     credits per million tokens of each model (unique provider + model).
 *
 * The tables are created empty (the start seeds the default rate, see tenshi/credits/CreditSeeder.ts).
 * It can run again (IF NOT EXISTS).
 */
export class Credits1795478401600 implements MigrationInterface {
    name = "Credits1795478401600";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `credit_wallets` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`owner_type` varchar(20) NOT NULL, " +
            "`owner_id` varchar(100) NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`balance` bigint UNSIGNED NOT NULL DEFAULT 0, " +
            "`reserved` bigint UNSIGNED NOT NULL DEFAULT 0, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_credit_wallets_owner` (`owner_type`, `owner_id`), " +
            "INDEX `IDX_credit_wallets_tenant` (`tenant_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `credit_ledger` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`wallet_id` int UNSIGNED NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`type` varchar(20) NOT NULL, " +
            "`amount` bigint NOT NULL, " +
            "`balance_after` bigint UNSIGNED NOT NULL, " +
            "`reserved_after` bigint UNSIGNED NOT NULL, " +
            "`reason` varchar(250) NOT NULL, " +
            "`reference` varchar(100) NULL DEFAULT NULL, " +
            "`idempotency_key` varchar(150) NOT NULL, " +
            "`created_by` varchar(100) NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_credit_ledger_idempotency` (`idempotency_key`), " +
            "INDEX `IDX_credit_ledger_wallet` (`wallet_id`, `id`), " +
            "INDEX `IDX_credit_ledger_tenant` (`tenant_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `credit_reservations` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`wallet_id` int UNSIGNED NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`amount` bigint UNSIGNED NOT NULL, " +
            "`consumed` bigint UNSIGNED NOT NULL DEFAULT 0, " +
            "`status` varchar(20) NOT NULL DEFAULT 'active', " +
            "`purpose` varchar(100) NOT NULL, " +
            "`run_id` varchar(36) NULL DEFAULT NULL, " +
            "`expires_at` datetime NOT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "INDEX `IDX_credit_reservations_status_expires` (`status`, `expires_at`), " +
            "INDEX `IDX_credit_reservations_wallet` (`wallet_id`), " +
            "INDEX `IDX_credit_reservations_tenant` (`tenant_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `credit_lots` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`wallet_id` int UNSIGNED NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`ledger_id` int UNSIGNED NOT NULL, " +
            "`source` varchar(20) NOT NULL, " +
            "`payment_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`credits` bigint UNSIGNED NOT NULL, " +
            "`remaining` bigint UNSIGNED NOT NULL, " +
            "`expires_at` datetime NULL DEFAULT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "INDEX `IDX_credit_lots_wallet` (`wallet_id`, `expires_at`), " +
            "INDEX `IDX_credit_lots_payment` (`payment_id`), " +
            "INDEX `IDX_credit_lots_expires` (`expires_at`), " +
            "INDEX `IDX_credit_lots_tenant` (`tenant_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `credit_packs` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`name` varchar(150) NOT NULL, " +
            "`credits` bigint UNSIGNED NOT NULL, " +
            "`price` bigint UNSIGNED NOT NULL, " +
            "`currency` char(3) NOT NULL, " +
            "`is_active` tinyint NOT NULL DEFAULT 1, " +
            "`sort_order` int NOT NULL DEFAULT 0, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_credit_rates` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`provider` varchar(50) NOT NULL, " +
            "`model` varchar(150) NOT NULL, " +
            "`input_per_million` bigint UNSIGNED NOT NULL, " +
            "`output_per_million` bigint UNSIGNED NOT NULL, " +
            "`cached_input_per_million` bigint UNSIGNED NULL DEFAULT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_ai_credit_rates_provider_model` (`provider`, `model`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `ai_credit_rates`");
        await queryRunner.query("DROP TABLE IF EXISTS `credit_packs`");
        await queryRunner.query("DROP TABLE IF EXISTS `credit_lots`");
        await queryRunner.query("DROP TABLE IF EXISTS `credit_reservations`");
        await queryRunner.query("DROP TABLE IF EXISTS `credit_ledger`");
        await queryRunner.query("DROP TABLE IF EXISTS `credit_wallets`");
    }
}
