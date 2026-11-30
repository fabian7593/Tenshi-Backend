import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The module webhooks: the outgoing webhooks (tenshi/entity/WebhookEndpoint.ts and WebhookDelivery.ts):
 *  - webhook_endpoints:  the addresses that receive events, with their secret encrypted;
 *  - webhook_deliveries: one row per event and endpoint (status, attempts, answer).
 *
 * It can run again on a database that already has them (IF NOT EXISTS).
 */
export class Webhooks1795478400710 implements MigrationInterface {
    name = "Webhooks1795478400710";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `webhook_endpoints` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`url` varchar(2000) NOT NULL, " +
            "`description` varchar(250) NULL, " +
            "`secret_encrypted` varchar(500) NOT NULL, " +
            "`events` text NOT NULL, " +
            "`is_active` tinyint NOT NULL DEFAULT '1', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "INDEX `IDX_webhook_endpoints_user` (`user_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `webhook_deliveries` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`endpoint_id` int UNSIGNED NOT NULL, " +
            "`event` varchar(100) NOT NULL, " +
            "`event_id` varchar(64) NOT NULL, " +
            "`payload` mediumtext NOT NULL, " +
            "`status` varchar(20) NOT NULL DEFAULT 'pending', " +
            "`attempts` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`response_code` int NULL, " +
            "`duration_ms` int UNSIGNED NULL, " +
            "`response_body` text NULL, " +
            "`last_error` varchar(500) NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "`delivered_at` datetime NULL, " +
            "INDEX `IDX_webhook_deliveries_endpoint` (`endpoint_id`, `created_date`), " +
            "INDEX `IDX_webhook_deliveries_created` (`created_date`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `webhook_deliveries`");
        await queryRunner.query("DROP TABLE IF EXISTS `webhook_endpoints`");
    }
}
