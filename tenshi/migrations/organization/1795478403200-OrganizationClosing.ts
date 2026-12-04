import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Closing an organization on the last paid day (module organizations): the day it is scheduled for, who asked, and the
 * subscription whose cancel at the end of the period the closing set. Nothing is deleted; the rows that exist keep working
 * (no closing scheduled). It can run again (it checks each column and the index first).
 */
export class OrganizationClosing1795478403200 implements MigrationInterface {
    name = "OrganizationClosing1795478403200";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "organizations", "closing_at", "datetime NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "closing_requested_by", "varchar(100) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "closing_subscription_id", "int UNSIGNED NULL DEFAULT NULL");
        await createIndexIfMissing(queryRunner, "organizations", "IDX_organizations_closing_at", ["status", "closing_at"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP INDEX `IDX_organizations_closing_at` ON `organizations`").catch(() => undefined);
        await dropColumnIfExists(queryRunner, "organizations", "closing_subscription_id");
        await dropColumnIfExists(queryRunner, "organizations", "closing_requested_by");
        await dropColumnIfExists(queryRunner, "organizations", "closing_at");
    }
}
