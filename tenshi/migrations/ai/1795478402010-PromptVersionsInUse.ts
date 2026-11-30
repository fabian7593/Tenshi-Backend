import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex } from "tenshi/persistance/MigrationHelpers";

/**
 * Every call and every step of a run says which version of the registry of prompts it used,
 * and what the guardrails did (module ai):
 *  - ai_usage:     prompt_key, prompt_version (0 = the seed file, without the module prompts) and
 *                  guardrails (what acted, e.g. "sensitive_data:redacted"; never the text);
 *  - ai_run_steps: prompt_key and prompt_version of the agent of the step (a run that goes on uses
 *                  the same version again).
 * Old rows keep NULL. It can run again (only what is missing is added).
 */
export class PromptVersionsInUse1795478402010 implements MigrationInterface {
    name = "PromptVersionsInUse1795478402010";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_usage", "prompt_key", "varchar(150) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_usage", "prompt_version", "int UNSIGNED NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_usage", "guardrails", "varchar(255) NULL DEFAULT NULL");
        await createIndexIfMissing(queryRunner, "ai_usage", "IDX_ai_usage_prompt", ["prompt_key", "prompt_version"]);
        await addColumnIfMissing(queryRunner, "ai_run_steps", "prompt_key", "varchar(150) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_run_steps", "prompt_version", "int UNSIGNED NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "ai_run_steps", "prompt_version");
        await dropColumnIfExists(queryRunner, "ai_run_steps", "prompt_key");
        if (await hasIndex(queryRunner, "ai_usage", "IDX_ai_usage_prompt")) {
            await queryRunner.query("DROP INDEX `IDX_ai_usage_prompt` ON `ai_usage`");
        }
        for (const column of ["guardrails", "prompt_version", "prompt_key"]) {
            await dropColumnIfExists(queryRunner, "ai_usage", column);
        }
    }
}
