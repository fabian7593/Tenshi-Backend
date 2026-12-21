import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 4 (spec 130, d16 to d19), the memory across conversations: ai_memories (what the AI remembers about a person, in each company)
 * and ai_memory_switches (the company, the person and a private chat). Nobody has a memory until they turn it on. It can run again.
 */
export class AiMemories1797100000000 implements MigrationInterface {
    name = "AiMemories1797100000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_memories` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`text` varchar(1000) NOT NULL, " +
            "`source` varchar(10) NOT NULL, " +
            "`conversation_id` varchar(36) NULL DEFAULT NULL, " +
            "`message_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`credits` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`use_count` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`last_used_date` datetime NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "INDEX `IDX_ai_memories_owner` (`user_id`, `tenant_id`), " +
            "INDEX `IDX_ai_memories_message` (`user_id`, `message_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_memory_switches` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`scope` varchar(10) NOT NULL, " +
            "`subject` varchar(150) NOT NULL, " +
            "`enabled` tinyint(1) NOT NULL DEFAULT 1, " +
            "`updated_by` varchar(100) NULL DEFAULT NULL, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_ai_memory_switches_scope_subject` (`scope`, `subject`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `ai_memory_switches`");
        await queryRunner.query("DROP TABLE IF EXISTS `ai_memories`");
    }
}
