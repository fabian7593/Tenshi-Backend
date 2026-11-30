import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex, quoteIdentifier } from "tenshi/persistance/MigrationHelpers";

/**
 * , the runs of agents that never stay half done (module ai; tenshi/ai/agents):
 *  - ai_runs: the run is a job of the durable queue (job_id, resumes, lease_token), its input and
 *    output, its pause (pause_reason, pause_detail, resume_decision, budget_override), its end
 *    (cancel_requested, close_reason, is_partial), its credits, its conversation, the organization
 *    (tenant_id) and updated_date (the job of the stuck runs reads it);
 *  - ai_run_steps: each row is the checkpoint of a step (input, output, tool_calls, credits,
 *    updated_date), one per (run, step): the old index becomes UNIQUE;
 *  - ai_messages: kind (message, run_partial, run_pause, run_decision, run_error) and run_id, so a
 *    conversation shows the runs with their pauses and decisions;
 *  - ai_conversations: tenant_id (multi-tenant: the organization it was started in).
 *
 * The runs of before (they ran inside the request, with no checkpoints) cannot go on: the ones that
 * were left open ("running", "awaiting_approval") are marked failed with the reason, and the ones
 * not approved by their review ("rejected") are completed with their last draft as a partial result.
 * No row is deleted. It can run again (only what is missing is added).
 */
export class AgentRuns1795478401800 implements MigrationInterface {
    name = "AgentRuns1795478401800";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        // ai_runs
        await addColumnIfMissing(queryRunner, "ai_runs", "tenant_id", "varchar(36) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_runs", "conversation_id", "varchar(36) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_runs", "input", "mediumtext NULL");
        await addColumnIfMissing(queryRunner, "ai_runs", "job_id", "int UNSIGNED NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_runs", "resumes", "int UNSIGNED NOT NULL DEFAULT '0'");
        await addColumnIfMissing(queryRunner, "ai_runs", "lease_token", "varchar(36) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_runs", "pause_reason", "varchar(30) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_runs", "pause_detail", "text NULL");
        await addColumnIfMissing(queryRunner, "ai_runs", "resume_decision", "text NULL");
        await addColumnIfMissing(queryRunner, "ai_runs", "budget_override", "tinyint NOT NULL DEFAULT 0");
        await addColumnIfMissing(queryRunner, "ai_runs", "cancel_requested", "tinyint NOT NULL DEFAULT 0");
        await addColumnIfMissing(queryRunner, "ai_runs", "close_reason", "varchar(20) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_runs", "is_partial", "tinyint NOT NULL DEFAULT 0");
        await addColumnIfMissing(queryRunner, "ai_runs", "credits", "int UNSIGNED NOT NULL DEFAULT '0'");
        await addColumnIfMissing(queryRunner, "ai_runs", "output", "mediumtext NULL");
        await addColumnIfMissing(queryRunner, "ai_runs", "updated_date", "datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
        await createIndexIfMissing(queryRunner, "ai_runs", "IDX_ai_runs_status", ["status", "updated_date"]);
        await createIndexIfMissing(queryRunner, "ai_runs", "IDX_ai_runs_tenant", ["tenant_id"]);

        // The runs of before 2.0 (no checkpoints, no job): they end with the reason, nothing is deleted
        await queryRunner.query(
            "UPDATE `ai_runs` SET `status` = 'failed', `error_message` = 'This run started before the runs of agents were jobs: it cannot go on', " +
            "`finished_date` = COALESCE(`finished_date`, `created_date`) WHERE `status` IN ('running', 'awaiting_approval') AND `job_id` IS NULL");
        await queryRunner.query(
            "UPDATE `ai_runs` SET `status` = 'completed', `is_partial` = 1, `output` = `output_preview` WHERE `status` = 'rejected'");

        // ai_run_steps: the checkpoint of each step, one row per (run, step)
        await addColumnIfMissing(queryRunner, "ai_run_steps", "input", "mediumtext NULL");
        await addColumnIfMissing(queryRunner, "ai_run_steps", "output", "mediumtext NULL");
        await addColumnIfMissing(queryRunner, "ai_run_steps", "tool_calls", "mediumtext NULL");
        await addColumnIfMissing(queryRunner, "ai_run_steps", "credits", "int UNSIGNED NOT NULL DEFAULT '0'");
        await addColumnIfMissing(queryRunner, "ai_run_steps", "updated_date", "datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
        if (!(await hasIndex(queryRunner, "ai_run_steps", "IDX_ai_run_steps_run_step"))) {
            const repeated = await queryRunner.query(
                "SELECT run_id, step_index FROM `ai_run_steps` GROUP BY run_id, step_index HAVING COUNT(*) > 1 LIMIT 1");
            if (repeated.length > 0) {
                throw new Error(`${this.name}: the run ${repeated[0].run_id} has the step ${repeated[0].step_index} twice in ai_run_steps; ` +
                    "keep one row of each step (the newest) and run the migrations again");
            }
            await queryRunner.query("CREATE UNIQUE INDEX `IDX_ai_run_steps_run_step` ON `ai_run_steps` (`run_id`, `step_index`)");
        }
        if (await hasIndex(queryRunner, "ai_run_steps", "IDX_ai_run_steps_run")) {
            await queryRunner.query("DROP INDEX `IDX_ai_run_steps_run` ON `ai_run_steps`");
        }

        // ai_messages: the runs in the conversations
        await addColumnIfMissing(queryRunner, "ai_messages", "kind", "varchar(20) NOT NULL DEFAULT 'message'");
        await addColumnIfMissing(queryRunner, "ai_messages", "run_id", "varchar(36) NULL DEFAULT NULL");
        await createIndexIfMissing(queryRunner, "ai_messages", "IDX_ai_messages_run", ["run_id"]);

        // ai_conversations: the organization (multi-tenant)
        await addColumnIfMissing(queryRunner, "ai_conversations", "tenant_id", "varchar(36) NULL DEFAULT NULL");
        await createIndexIfMissing(queryRunner, "ai_conversations", "IDX_ai_conversations_tenant", ["tenant_id"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await hasIndex(queryRunner, "ai_conversations", "IDX_ai_conversations_tenant")) {
            await queryRunner.query("DROP INDEX `IDX_ai_conversations_tenant` ON `ai_conversations`");
        }
        await dropColumnIfExists(queryRunner, "ai_conversations", "tenant_id");

        if (await hasIndex(queryRunner, "ai_messages", "IDX_ai_messages_run")) {
            await queryRunner.query("DROP INDEX `IDX_ai_messages_run` ON `ai_messages`");
        }
        await dropColumnIfExists(queryRunner, "ai_messages", "run_id");
        await dropColumnIfExists(queryRunner, "ai_messages", "kind");

        await createIndexIfMissing(queryRunner, "ai_run_steps", "IDX_ai_run_steps_run", ["run_id", "step_index"]);
        if (await hasIndex(queryRunner, "ai_run_steps", "IDX_ai_run_steps_run_step")) {
            await queryRunner.query("DROP INDEX `IDX_ai_run_steps_run_step` ON `ai_run_steps`");
        }
        for (const column of ["updated_date", "credits", "tool_calls", "output", "input"]) {
            await dropColumnIfExists(queryRunner, "ai_run_steps", column);
        }

        for (const index of ["IDX_ai_runs_tenant", "IDX_ai_runs_status"]) {
            if (await hasIndex(queryRunner, "ai_runs", index)) {
                await queryRunner.query(`DROP INDEX ${quoteIdentifier(index)} ON \`ai_runs\``);
            }
        }
        for (const column of ["updated_date", "output", "credits", "is_partial", "close_reason", "cancel_requested", "budget_override",
                              "resume_decision", "pause_detail", "pause_reason", "lease_token", "resumes", "job_id", "input",
                              "conversation_id", "tenant_id"]) {
            await dropColumnIfExists(queryRunner, "ai_runs", column);
        }
    }
}
