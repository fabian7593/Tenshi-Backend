import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.18: a conversation keeps the summary of its older messages ("Summarize and go on"): the text, the last message
 * it covers, what it cost and when. It can run again (only what is missing is added).
 */
export class ConversationSummary1795478404720 implements MigrationInterface {
    name = "ConversationSummary1795478404720";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_conversations", "summary", "mediumtext NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_conversations", "summary_until_id", "int UNSIGNED NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_conversations", "summary_credits", "int UNSIGNED NOT NULL DEFAULT '0'");
        await addColumnIfMissing(queryRunner, "ai_conversations", "summarized_date", "datetime NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const column of ["summarized_date", "summary_credits", "summary_until_id", "summary"]) {
            await dropColumnIfExists(queryRunner, "ai_conversations", column);
        }
    }
}
