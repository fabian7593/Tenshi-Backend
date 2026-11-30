import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The registry of versioned prompts (module prompts; tenshi/entity/AiPrompt.ts and
 * AiPromptVersion.ts):
 *  - ai_prompts:         one row per key ("support.reply"), with its active version, the one before
 *                        it (the rollback) and its A/B experiment;
 *  - ai_prompt_versions: the versions of each prompt (template, model, temperature, schema, notes,
 *                        state, who published it and the hash of its content).
 *
 * The tables are created empty (the seed files of the project fill them at the start). It can run
 * again (IF NOT EXISTS).
 */
export class Prompts1795478402000 implements MigrationInterface {
    name = "Prompts1795478402000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_prompts` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`key` varchar(150) NOT NULL, " +
            "`description` text NULL, " +
            "`active_version_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`previous_version_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`experiment_version_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`experiment_percent` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`experiment_flag` varchar(100) NULL DEFAULT NULL, " +
            "`user_id` varchar(100) NULL DEFAULT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NULL DEFAULT NULL, " +
            "UNIQUE INDEX `UQ_ai_prompts_key` (`key`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_prompt_versions` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`prompt_id` int UNSIGNED NOT NULL, " +
            "`version` int UNSIGNED NOT NULL, " +
            "`template` mediumtext NOT NULL, " +
            "`variables` text NOT NULL, " +
            "`model` varchar(150) NULL DEFAULT NULL, " +
            "`temperature` decimal(4,2) NULL DEFAULT NULL, " +
            "`output_schema` mediumtext NULL, " +
            "`notes` text NULL, " +
            "`status` varchar(20) NOT NULL DEFAULT 'draft', " +
            "`source` varchar(20) NOT NULL DEFAULT 'admin', " +
            "`content_hash` char(64) NOT NULL, " +
            "`created_by` varchar(100) NULL DEFAULT NULL, " +
            "`published_by` varchar(100) NULL DEFAULT NULL, " +
            "`published_date` datetime NULL DEFAULT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NULL DEFAULT NULL, " +
            "UNIQUE INDEX `IDX_ai_prompt_versions_prompt_version` (`prompt_id`, `version`), " +
            "INDEX `IDX_ai_prompt_versions_prompt_hash` (`prompt_id`, `content_hash`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `ai_prompt_versions`");
        await queryRunner.query("DROP TABLE IF EXISTS `ai_prompts`");
    }
}
