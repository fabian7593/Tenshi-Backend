import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The module payments (tenshi/entity/Payment.ts, PaymentEvent.ts, Refund.ts and PaymentProof.ts):
 *  - payments:       every payment, amounts as BIGINT in minor units, unique reference and idempotency key;
 *  - payment_events: the webhooks of the providers, unique per (provider, event id);
 *  - refunds, payment_proofs.
 *
 * It can run again on a database that already has them (IF NOT EXISTS). The idempotency of the
 * refunds and the hash of the requests are added by PaymentIdempotency1795478401100.
 */
export class Payments1795478400820 implements MigrationInterface {
    name = "Payments1795478400820";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `payments` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`reference` varchar(40) NOT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`amount` bigint UNSIGNED NOT NULL, " +
            "`currency` char(3) NOT NULL, " +
            "`status` varchar(30) NOT NULL, " +
            "`flow` varchar(20) NOT NULL, " +
            "`provider` varchar(30) NOT NULL, " +
            "`provider_payment_id` varchar(255) NULL, " +
            "`idempotency_key` varchar(150) NOT NULL, " +
            "`request_hash` char(64) NULL, " +
            "`purpose` varchar(30) NOT NULL DEFAULT 'one_time', " +
            "`subscription_id` int UNSIGNED NULL, " +
            "`plan_code` varchar(50) NULL, " +
            "`amount_refunded` bigint UNSIGNED NOT NULL DEFAULT '0', " +
            "`failure_reason` varchar(500) NULL, " +
            "`next_action` text NULL, " +
            "`metadata` text NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "`succeeded_at` datetime NULL, " +
            "UNIQUE INDEX `IDX_payments_reference` (`reference`), " +
            "UNIQUE INDEX `IDX_payments_idempotency_key` (`idempotency_key`), " +
            "INDEX `IDX_payments_provider_payment` (`provider`, `provider_payment_id`), " +
            "INDEX `IDX_payments_user` (`user_id`, `created_date`), " +
            "INDEX `IDX_payments_status_created` (`status`, `created_date`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `payment_events` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`provider` varchar(30) NOT NULL, " +
            "`provider_event_id` varchar(255) NOT NULL, " +
            "`type` varchar(100) NOT NULL, " +
            "`payment_id` int UNSIGNED NULL, " +
            "`status` varchar(20) NOT NULL DEFAULT 'received', " +
            "`summary` text NULL, " +
            "`error` varchar(500) NULL, " +
            "`received_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`processed_at` datetime NULL, " +
            "UNIQUE INDEX `IDX_payment_events_provider_event` (`provider`, `provider_event_id`), " +
            "INDEX `IDX_payment_events_payment` (`payment_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `refunds` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`payment_id` int UNSIGNED NOT NULL, " +
            "`amount` bigint UNSIGNED NOT NULL, " +
            "`currency` char(3) NOT NULL, " +
            "`status` varchar(20) NOT NULL, " +
            "`provider_refund_id` varchar(255) NULL, " +
            "`reason` varchar(250) NULL, " +
            "`created_by` varchar(100) NULL, " +
            "`idempotency_key` varchar(150) NULL, " +
            "`request_hash` char(64) NULL, " +
            "`failure_reason` varchar(500) NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_refunds_idempotency_key` (`idempotency_key`), " +
            "INDEX `IDX_refunds_payment` (`payment_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `payment_proofs` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`payment_id` int UNSIGNED NOT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`file_key` varchar(512) NOT NULL, " +
            "`file_name` varchar(255) NOT NULL, " +
            "`content_type` varchar(100) NOT NULL, " +
            "`size` int UNSIGNED NOT NULL, " +
            "`status` varchar(20) NOT NULL DEFAULT 'submitted', " +
            "`reviewed_by` varchar(100) NULL, " +
            "`review_note` varchar(500) NULL, " +
            "`reviewed_at` datetime NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "INDEX `IDX_payment_proofs_payment` (`payment_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `payment_proofs`");
        await queryRunner.query("DROP TABLE IF EXISTS `refunds`");
        await queryRunner.query("DROP TABLE IF EXISTS `payment_events`");
        await queryRunner.query("DROP TABLE IF EXISTS `payments`");
    }
}
