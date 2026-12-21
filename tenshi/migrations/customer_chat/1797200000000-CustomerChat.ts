import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * Spec 130 (5.10): the chat for the customers of each company: customer_chat_settings (one per company), customer_chat_conversations
 * (one per visitor and visit) and customer_chat_messages. It can run again.
 */
export class CustomerChat1797200000000 implements MigrationInterface {
    name = "CustomerChat1797200000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `customer_chat_settings` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`space` varchar(120) NOT NULL, " +
            "`user_id` varchar(100) NULL DEFAULT NULL, " +
            "`changed_by` varchar(100) NULL DEFAULT NULL, " +
            "`enabled` tinyint(1) NOT NULL DEFAULT 0, " +
            "`greeting` varchar(300) NULL DEFAULT NULL, " +
            "`color` varchar(7) NULL DEFAULT NULL, " +
            "`sources` varchar(10) NOT NULL DEFAULT 'all', " +
            "`source_ids` text NOT NULL, " +
            "`origins` text NOT NULL, " +
            "`hosted_page` tinyint(1) NOT NULL DEFAULT 1, " +
            "`public_key` varchar(40) NOT NULL, " +
            "`monthly_limit` int UNSIGNED NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "PRIMARY KEY (`id`), " +
            "UNIQUE INDEX `IDX_customer_chat_settings_space` (`space`), " +
            "UNIQUE INDEX `IDX_customer_chat_settings_key` (`public_key`), " +
            "INDEX `IDX_customer_chat_settings_tenant` (`tenant_id`)" +
            ") ENGINE=InnoDB");
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `customer_chat_conversations` (" +
            "`id` varchar(36) NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`space` varchar(120) NOT NULL, " +
            "`visitor_hash` char(64) NOT NULL, " +
            "`language` varchar(10) NOT NULL DEFAULT 'en', " +
            "`origin` varchar(200) NULL DEFAULT NULL, " +
            "`messages` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`counted` tinyint(1) NOT NULL DEFAULT 1, " +
            "`email` varchar(254) NULL DEFAULT NULL, " +
            "`email_date` datetime NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`last_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "PRIMARY KEY (`id`), " +
            "INDEX `IDX_customer_chat_conversations_space` (`space`, `created_date`), " +
            "INDEX `IDX_customer_chat_conversations_visitor` (`visitor_hash`), " +
            "INDEX `IDX_customer_chat_conversations_last` (`last_date`), " +
            "INDEX `IDX_customer_chat_conversations_tenant` (`tenant_id`)" +
            ") ENGINE=InnoDB");
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `customer_chat_messages` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`conversation_id` varchar(36) NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`role` varchar(10) NOT NULL, " +
            "`kind` varchar(20) NOT NULL, " +
            "`content` text NOT NULL, " +
            "`credits` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`created_date` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), " +
            "PRIMARY KEY (`id`), " +
            "INDEX `IDX_customer_chat_messages_conversation` (`conversation_id`, `id`), " +
            "INDEX `IDX_customer_chat_messages_tenant` (`tenant_id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `customer_chat_messages`");
        await queryRunner.query("DROP TABLE IF EXISTS `customer_chat_conversations`");
        await queryRunner.query("DROP TABLE IF EXISTS `customer_chat_settings`");
    }
}
