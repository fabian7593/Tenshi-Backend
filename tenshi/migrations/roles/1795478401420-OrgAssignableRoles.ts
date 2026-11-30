import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Multi-tenant (Tenshi 2.0): roles.is_org_assignable, the roles an organization may give
 * to its members and in its invitations. Only the super admin changes it. When the column is added
 * the system roles client and owner get it (the seed marks them too when it creates them); every
 * other role stays unmarked, so a role of the platform can never be handed out by an organization.
 *
 * It can run again on a database that already has the column (nothing is changed then).
 */
export class OrgAssignableRoles1795478401420 implements MigrationInterface {
    name = "OrgAssignableRoles1795478401420";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        if (await addColumnIfMissing(queryRunner, "roles", "is_org_assignable", "tinyint NOT NULL DEFAULT '0'")) {
            await queryRunner.query("UPDATE `roles` SET `is_org_assignable` = 1 WHERE `system_key` IN ('client', 'owner')");
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "roles", "is_org_assignable");
    }
}
