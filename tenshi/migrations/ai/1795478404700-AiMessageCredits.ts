import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.15: an answer of the chat keeps the AI credits it was charged, so a conversation shows the cost of each
 * answer again. It can run again (only what is missing is added).
 */
export class AiMessageCredits1795478404700 implements MigrationInterface {
    name = "AiMessageCredits1795478404700";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_messages", "credits", "int UNSIGNED NOT NULL DEFAULT '0'");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "ai_messages", "credits");
    }
}
