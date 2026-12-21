import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 4: who started a job and for which company (My tasks of each person, and the jobs of the platform for the super
 * admin), and its title in words ("customers.csv"). Jobs of the system (emails, webhooks) keep them empty. It can run again.
 */
export class JobOwners1797300000000 implements MigrationInterface {
    name = "JobOwners1797300000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "jobs", "user_id", "varchar(100) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "jobs", "organization_id", "varchar(36) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "jobs", "title", "varchar(200) NULL DEFAULT NULL");
        await createIndexIfMissing(queryRunner, "jobs", "IDX_jobs_user", ["user_id", "id"]);
        await createIndexIfMissing(queryRunner, "jobs", "IDX_jobs_organization", ["organization_id", "id"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "jobs", "title");
        await dropColumnIfExists(queryRunner, "jobs", "organization_id");
        await dropColumnIfExists(queryRunner, "jobs", "user_id");
    }
}
