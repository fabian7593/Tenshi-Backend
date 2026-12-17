import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.25: ai_messages.cards, what the chat draws under an answer ([{ kind, data }], JSON): the query of a report, never its
 * data. It can run again.
 */
export class AiMessageCards1795478404780 implements MigrationInterface {
    name = "AiMessageCards1795478404780";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_messages", "cards", "text NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "ai_messages", "cards");
    }
}
