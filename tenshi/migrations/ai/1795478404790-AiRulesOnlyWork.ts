import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/** 3.1.25: ai_rules.only_work, whether the AI of a company helps only with its work (on). It can run again. */
export class AiRulesOnlyWork1795478404790 implements MigrationInterface {
    name = "AiRulesOnlyWork1795478404790";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_rules", "only_work", "tinyint(1) NOT NULL DEFAULT 1");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "ai_rules", "only_work");
    }
}
