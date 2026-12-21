import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 4: how the work of a job that ended well really went ("failed": an import whose file had no column "email").
 * The queue ran it without an error, but the person must read "failed", and the filter "failed" must find it. Empty for
 * every other job. It can run again.
 */
export class JobOutcome1797300000200 implements MigrationInterface {
    name = "JobOutcome1797300000200";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "jobs", "outcome", "varchar(20) NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "jobs", "outcome");
    }
}
