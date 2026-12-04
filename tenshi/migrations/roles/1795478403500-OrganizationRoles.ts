import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex } from "tenshi/persistance/MigrationHelpers";

/**
 * Roles per company (multi-tenant, module roles). A company may edit a copy of the global role templates marked
 * org_editable and make roles of its own (levels 11 to 59):
 *  - roles.org_editable   the template can be copied and edited by a company (the client and admin roles at first);
 *  - roles.based_on       the code of the template a company's copy comes from (NULL: a template or an own role);
 *  - roles.scope_key      generated (STORED): the company id, or '' for the global roles;
 *  - unique (scope_key, code) replaces unique (code): a company's copy keeps the code of its template, so the members
 *    that have the role keep it and simply get the company's version. A MariaDB unique index treats NULL as different
 *    values, so the generated column is what makes "one code per company" and "one global code" real.
 *
 * organization_id (reserved since 2.0) is what makes a row a company's. Nothing is deleted or rewritten; the global roles
 * keep scope_key ''. It can run again.
 */
export class OrganizationRoles1795478403500 implements MigrationInterface {
    name = "OrganizationRoles1795478403500";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        if (await addColumnIfMissing(queryRunner, "roles", "org_editable", "tinyint NOT NULL DEFAULT '0'")) {
            await queryRunner.query("UPDATE `roles` SET `org_editable` = 1 WHERE `system_key` IN ('client', 'admin') AND `organization_id` IS NULL");
        }
        await addColumnIfMissing(queryRunner, "roles", "based_on", "varchar(100) NULL DEFAULT NULL");
        if (await addColumnIfMissing(queryRunner, "roles", "scope_key", "varchar(36) GENERATED ALWAYS AS (COALESCE(`organization_id`, '')) STORED")) {
            await this.rememberExpression(queryRunner);
        }
        await createIndexIfMissing(queryRunner, "roles", "UQ_roles_scope_code", ["scope_key", "code"], true);
        if (await hasIndex(queryRunner, "roles", "UQ_roles_code")) {
            await queryRunner.query("DROP INDEX `UQ_roles_code` ON `roles`");
        }
    }

    /**
     * TypeORM keeps the expression of a generated column in its own table (typeorm_metadata) and compares the entity with it:
     * a column added by a migration needs its row there, or the schema check sees a difference that is not one.
     */
    private async rememberExpression(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `typeorm_metadata` (`type` varchar(255) NOT NULL, `database` varchar(255) NULL, `schema` varchar(255) NULL, " +
            "`table` varchar(255) NULL, `name` varchar(255) NULL, `value` text NULL) ENGINE=InnoDB");
        const [{ db }] = await queryRunner.query("SELECT DATABASE() AS db");
        await queryRunner.query("DELETE FROM `typeorm_metadata` WHERE `type` = 'GENERATED_COLUMN' AND `schema` = ? AND `table` = 'roles' AND `name` = 'scope_key'", [db]);
        await queryRunner.query(
            "INSERT INTO `typeorm_metadata` (`type`, `database`, `schema`, `table`, `name`, `value`) VALUES ('GENERATED_COLUMN', NULL, ?, 'roles', 'scope_key', ?)",
            [db, "coalesce(`organization_id`,'')"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // Only possible while no company has a role (a copy shares the code of its template)
        const [{ n }] = await queryRunner.query("SELECT COUNT(*) AS n FROM `roles` WHERE `organization_id` IS NOT NULL");
        if (Number(n) > 0) throw new Error("Cannot go back: companies have roles of their own (roles.organization_id). Nothing was changed.");
        await createIndexIfMissing(queryRunner, "roles", "UQ_roles_code", ["code"], true);
        if (await hasIndex(queryRunner, "roles", "UQ_roles_scope_code")) {
            await queryRunner.query("DROP INDEX `UQ_roles_scope_code` ON `roles`");
        }
        await dropColumnIfExists(queryRunner, "roles", "scope_key");
        await queryRunner.query("DELETE FROM `typeorm_metadata` WHERE `type` = 'GENERATED_COLUMN' AND `schema` = DATABASE() AND `table` = 'roles' AND `name` = 'scope_key'").catch(() => undefined);
        await dropColumnIfExists(queryRunner, "roles", "based_on");
        await dropColumnIfExists(queryRunner, "roles", "org_editable");
    }
}
