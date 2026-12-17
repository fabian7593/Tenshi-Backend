import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/** 3.1.27: ai_runs.knowledge, what the person let a run look in (its files, the web, what the model knows). It can run again. */
export class AiRunKnowledge1795478404820 implements MigrationInterface {
    name = "AiRunKnowledge1795478404820";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_runs", "knowledge", "varchar(40) NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "ai_runs", "knowledge");
    }
}
