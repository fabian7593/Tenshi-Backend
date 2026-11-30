import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * Tables of the AI layer (tenshi/ai/entities), installed with the module ai. Once installed they
 * stay when MODULES.ai is turned off (empty tables cost nothing; turning it on again needs no migration):
 *  - ai_usage:          one row per call to a provider (tokens, cost, latency; never the prompt);
 *  - ai_conversations:  chats of each user, and ai_messages: their messages;
 *  - ai_runs:           runs of agents, and ai_run_steps: their steps (the trace).
 * The chunks of RAG (ai_chunks) need vectors: tenshi/migrations/vector (the module vector).
 */
export class AiCore1795478400400 implements MigrationInterface {
    name = "AiCore1795478400400";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_usage` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`user_id` varchar(100) NULL, " +
            "`purpose` varchar(100) NOT NULL, " +
            "`operation` varchar(20) NOT NULL, " +
            "`provider` varchar(50) NOT NULL, " +
            "`model` varchar(150) NOT NULL, " +
            "`profile` varchar(50) NOT NULL, " +
            "`input_tokens` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`output_tokens` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`total_tokens` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`cost_usd` decimal(14,6) NOT NULL, " +
            "`latency_ms` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`status` varchar(20) NOT NULL, " +
            "`error_code` varchar(50) NULL, " +
            "`run_id` varchar(36) NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "INDEX `IDX_ai_usage_user_created` (`user_id`, `created_date`), " +
            "INDEX `IDX_ai_usage_run` (`run_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_conversations` (" +
            "`id` varchar(36) NOT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`title` varchar(200) NOT NULL, " +
            "`profile` varchar(50) NOT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "INDEX `IDX_ai_conversations_user` (`user_id`, `updated_date`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_messages` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`conversation_id` varchar(36) NOT NULL, " +
            "`role` varchar(20) NOT NULL, " +
            "`content` mediumtext NOT NULL, " +
            "`input_tokens` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`output_tokens` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`model` varchar(150) NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "INDEX `IDX_ai_messages_conversation` (`conversation_id`, `id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_runs` (" +
            "`id` varchar(36) NOT NULL, " +
            "`user_id` varchar(100) NULL, " +
            "`name` varchar(100) NOT NULL, " +
            "`status` varchar(30) NOT NULL, " +
            "`steps` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`input_tokens` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`output_tokens` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`duration_ms` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`output_preview` text NULL, " +
            "`error_message` varchar(500) NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`finished_date` datetime NULL, " +
            "INDEX `IDX_ai_runs_user` (`user_id`, `created_date`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_run_steps` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`run_id` varchar(36) NOT NULL, " +
            "`step_index` int UNSIGNED NOT NULL, " +
            "`agent` varchar(100) NOT NULL, " +
            "`kind` varchar(30) NOT NULL, " +
            "`round` int UNSIGNED NOT NULL DEFAULT '1', " +
            "`status` varchar(30) NOT NULL, " +
            "`summary` text NULL, " +
            "`provider` varchar(50) NULL, " +
            "`model` varchar(150) NULL, " +
            "`input_tokens` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`output_tokens` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`duration_ms` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "INDEX `IDX_ai_run_steps_run` (`run_id`, `step_index`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `ai_run_steps`");
        await queryRunner.query("DROP TABLE IF EXISTS `ai_runs`");
        await queryRunner.query("DROP TABLE IF EXISTS `ai_messages`");
        await queryRunner.query("DROP TABLE IF EXISTS `ai_conversations`");
        await queryRunner.query("DROP TABLE IF EXISTS `ai_usage`");
    }
}
