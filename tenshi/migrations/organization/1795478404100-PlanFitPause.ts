import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "@TenshiJS/persistance/MigrationHelpers";

/**
 * What does not fit the plan is paused, never deleted (module organizations, 2.1p): organizations.paused_at and paused_reason (a client
 * workspace paused: nobody enters, its data stays) and organization_members.suspended_reason and suspended_at (why and when a member was
 * suspended: "plan_limit" comes back by itself when the plan grows, null was by hand). Nothing is deleted, no existing row changes (every
 * new column starts null), and it can run again.
 */
export class PlanFitPause1795478404100 implements MigrationInterface {
    name = "PlanFitPause1795478404100";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "organizations", "paused_at", "datetime NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "paused_reason", "varchar(30) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organization_members", "suspended_reason", "varchar(30) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organization_members", "suspended_at", "datetime NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "organization_members", "suspended_at");
        await dropColumnIfExists(queryRunner, "organization_members", "suspended_reason");
        await dropColumnIfExists(queryRunner, "organizations", "paused_reason");
        await dropColumnIfExists(queryRunner, "organizations", "paused_at");
    }
}
