import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.10, useful / not useful:
 *  - ai_messages: the provider, the level and the prompt (key and version) of an answer;
 *  - ai_feedback: what a person said of an answer (useful, reason, comment), one per person and answer, with
 *    what wrote it, for the evaluations and the A/B tests of the prompts.
 * It can run again (only what is missing is added).
 */
export class AiFeedback1795478404670 implements MigrationInterface {
    name = "AiFeedback1795478404670";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_messages", "provider", "varchar(50) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_messages", "tier", "varchar(20) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_messages", "prompt_key", "varchar(150) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_messages", "prompt_version", "int UNSIGNED NULL DEFAULT NULL");
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_feedback` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`message_id` int UNSIGNED NOT NULL, " +
            "`conversation_id` varchar(36) NOT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`organization_id` varchar(36) NULL DEFAULT NULL, " +
            "`useful` tinyint(1) NOT NULL, " +
            "`reason` varchar(30) NULL DEFAULT NULL, " +
            "`comment` text NULL, " +
            "`provider` varchar(50) NULL DEFAULT NULL, " +
            "`model` varchar(150) NULL DEFAULT NULL, " +
            "`tier` varchar(20) NULL DEFAULT NULL, " +
            "`prompt_key` varchar(150) NULL DEFAULT NULL, " +
            "`prompt_version` int UNSIGNED NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_ai_feedback_message_user` (`message_id`, `user_id`), " +
            "INDEX `IDX_ai_feedback_organization` (`organization_id`, `created_date`), " +
            "INDEX `IDX_ai_feedback_prompt` (`prompt_key`, `prompt_version`), " +
            "INDEX `IDX_ai_feedback_created` (`created_date`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `ai_feedback`");
        for (const column of ["prompt_version", "prompt_key", "tier", "provider"]) {
            await dropColumnIfExists(queryRunner, "ai_messages", column);
        }
    }
}
