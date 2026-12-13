import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.11, sharing a conversation inside the organization:
 *  - ai_conversations: shared_with ("none", "organization" or "people") and shared_date;
 *  - ai_conversation_shares: the people of "people", one row each.
 * Nothing is shared until its owner says so. It can run again (only what is missing is added).
 */
export class ConversationSharing1795478404680 implements MigrationInterface {
    name = "ConversationSharing1795478404680";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_conversations", "shared_with", "varchar(20) NOT NULL DEFAULT 'none'");
        await addColumnIfMissing(queryRunner, "ai_conversations", "shared_date", "datetime NULL DEFAULT NULL");
        await createIndexIfMissing(queryRunner, "ai_conversations", "IDX_ai_conversations_shared", ["tenant_id", "shared_with", "shared_date"]);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_conversation_shares` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`conversation_id` varchar(36) NOT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_ai_conversation_shares_conversation_user` (`conversation_id`, `user_id`), " +
            "INDEX `IDX_ai_conversation_shares_user` (`user_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `ai_conversation_shares`");
        if (await hasIndex(queryRunner, "ai_conversations", "IDX_ai_conversations_shared")) {
            await queryRunner.query("DROP INDEX `IDX_ai_conversations_shared` ON `ai_conversations`");
        }
        await dropColumnIfExists(queryRunner, "ai_conversations", "shared_date");
        await dropColumnIfExists(queryRunner, "ai_conversations", "shared_with");
    }
}
