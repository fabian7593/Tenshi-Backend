import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex } from "tenshi/persistance/MigrationHelpers";

/**
 * Multi-tenant (Tenshi 2.0): user_sessions.organization_id, the organization of the
 * tokens of each session (claim "org"). The login report reads it, and leaving or closing an
 * organization closes its sessions (the index). Null in single mode.
 *
 * It can run again on a database that already has them (columns and indexes only when missing).
 */
export class SessionOrganization1795478401400 implements MigrationInterface {
    name = "SessionOrganization1795478401400";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "user_sessions", "organization_id", "varchar(36) NULL");
        await createIndexIfMissing(queryRunner, "user_sessions", "IDX_user_sessions_organization", ["organization_id", "ended_at"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await hasIndex(queryRunner, "user_sessions", "IDX_user_sessions_organization")) {
            await queryRunner.query("DROP INDEX `IDX_user_sessions_organization` ON `user_sessions`");
        }
        await dropColumnIfExists(queryRunner, "user_sessions", "organization_id");
    }
}
