import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The receipts of the module payments:
 *  - receipts: one per succeeded payment (unique payment_id), numbered "<PREFIX><YEAR>-<6 digits>" (unique number). The
 *    snapshot is the JSON taken when it was issued: later changes to the plan, the prices or the billing details never
 *    change a receipt;
 *  - receipt_counters: the last number given per prefix and year. The row is locked while a number is taken, so
 *    numbers have no gaps and two payments at the same moment never get the same one.
 *
 * It can run again (IF NOT EXISTS).
 */
export class Receipts1795478403740 implements MigrationInterface {
    name = "Receipts1795478403740";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `receipt_counters` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`prefix` varchar(20) NOT NULL, " +
            "`year` smallint UNSIGNED NOT NULL, " +
            "`last_number` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_receipt_counters_prefix_year` (`prefix`, `year`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `receipts` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`number` varchar(40) NOT NULL, " +
            "`payment_id` int UNSIGNED NOT NULL, " +
            "`owner_id` varchar(100) NOT NULL, " +
            "`organization_id` varchar(36) NULL DEFAULT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`currency` varchar(10) NOT NULL, " +
            "`total` bigint UNSIGNED NOT NULL DEFAULT '0', " +
            "`language` varchar(5) NOT NULL DEFAULT 'en', " +
            "`snapshot` longtext NOT NULL, " +
            "`issued_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_receipts_payment` (`payment_id`), " +
            "UNIQUE INDEX `IDX_receipts_number` (`number`), " +
            "INDEX `IDX_receipts_owner` (`owner_id`, `issued_at`), " +
            "INDEX `IDX_receipts_user` (`user_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `receipts`");
        await queryRunner.query("DROP TABLE IF EXISTS `receipt_counters`");
    }
}
