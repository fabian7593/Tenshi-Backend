import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/** 3.1.27: ai_runs.error_code, why a run failed for the person who reads it. It can run again. */
export class AiRunErrorCode1795478404800 implements MigrationInterface {
    name = "AiRunErrorCode1795478404800";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_runs", "error_code", "varchar(40) NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "ai_runs", "error_code");
    }
}
