import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.23, the chat uses the app:
 *
 *   - ai_knowledge_policies.app_mode, app_default and app_level: what a company decided about the app (null: it decided the
 *     rest before 3.1.23, so the app follows AI.KNOWLEDGE.DEFAULTS.APP);
 *   - ai_messages.tools: the tools of the app an answer used (JSON); unconfirmed: the answer says that something was done in the
 *     app, and nothing was;
 *   - ai_model_exams: the exams of the models that work as agents (tenshi/ai/agents/exam).
 *
 * It can run again.
 */
export class ChatUsesApp1795478404760 implements MigrationInterface {
    name = "ChatUsesApp1795478404760";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_knowledge_policies", "app_mode", "varchar(10) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_knowledge_policies", "app_default", "tinyint(1) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_knowledge_policies", "app_level", "varchar(10) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_messages", "tools", "text NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_messages", "unconfirmed", "tinyint NOT NULL DEFAULT 0");
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_model_exams` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`provider` varchar(50) NOT NULL, " +
            "`model` varchar(150) NOT NULL, " +
            "`version` int UNSIGNED NOT NULL, " +
            "`status` varchar(10) NOT NULL, " +
            "`percent` decimal(5,1) NOT NULL DEFAULT 0.0, " +
            "`passed` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`done` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`total` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`safety_failures` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`no_tools` tinyint(1) NOT NULL DEFAULT 0, " +
            "`details` mediumtext NULL DEFAULT NULL, " +
            "`input_tokens` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`output_tokens` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`error_message` varchar(500) NULL DEFAULT NULL, " +
            "`started_by` varchar(100) NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`finished_date` datetime NULL DEFAULT NULL, " +
            "PRIMARY KEY (`id`), " +
            "INDEX `IDX_ai_model_exams_model` (`provider`, `model`, `id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `ai_model_exams`");
        await dropColumnIfExists(queryRunner, "ai_messages", "unconfirmed");
        await dropColumnIfExists(queryRunner, "ai_messages", "tools");
        for (const column of ["app_level", "app_default", "app_mode"]) await dropColumnIfExists(queryRunner, "ai_knowledge_policies", column);
    }
}
