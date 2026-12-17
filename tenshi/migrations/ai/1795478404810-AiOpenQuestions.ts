import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.27: the question a conversation is answering now. answering_since: the last sign of life of who writes the answer (null: nobody
 * writes one); answering_stop: the person asked to stop it. It can run again.
 */
export class AiOpenQuestions1795478404810 implements MigrationInterface {
    name = "AiOpenQuestions1795478404810";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_conversations", "answering_since", "datetime NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_conversations", "answering_stop", "tinyint NOT NULL DEFAULT 0");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "ai_conversations", "answering_stop");
        await dropColumnIfExists(queryRunner, "ai_conversations", "answering_since");
    }
}
