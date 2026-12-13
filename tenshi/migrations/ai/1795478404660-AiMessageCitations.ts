import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.9: an answer of the chat that read sources or attachments keeps its citations (JSON, as the API answers them),
 * so a conversation shows them again. It can run again (only what is missing is added).
 */
export class AiMessageCitations1795478404660 implements MigrationInterface {
    name = "AiMessageCitations1795478404660";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_messages", "citations", "text NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "ai_messages", "citations");
    }
}
