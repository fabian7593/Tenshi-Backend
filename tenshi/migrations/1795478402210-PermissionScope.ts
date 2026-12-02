import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * The scope of a permission (Tenshi 2.1): permissions.scope is "platform" (reaches the whole application) or
 * "organization" (inside the active organization). In multi-tenant mode the admin role holds only the second kind.
 * Every existing permission starts as "platform" (the safe value); the seed of the next start writes the scope
 * each module declares (defineModule, permissions[].scope).
 *
 * It can run again on a database that already has the column.
 */
export class PermissionScope1795478402210 implements MigrationInterface {
    name = "PermissionScope1795478402210";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "permissions", "scope", "varchar(20) NOT NULL DEFAULT 'platform'");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "permissions", "scope");
    }
}
