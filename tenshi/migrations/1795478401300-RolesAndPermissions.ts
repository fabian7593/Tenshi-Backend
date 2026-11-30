import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily, createIndexIfMissing, hasIndex } from "tenshi/persistance/MigrationHelpers";

/**
 * Roles and permissions in the database (Tenshi 2.0). See tenshi/rbac.
 *
 *  - roles:             the roles (code = users.role_code), with a level (nobody manages a role or a
 *                       user of their level or higher) and the system roles (system_key super_admin,
 *                       admin, client). organization_id is reserved for the roles of an organization
 *                       (multi-tenant): null = a role of the whole application;
 *  - permissions:       the catalog of permissions ("payment.update", "role.manage", "ui.audit"...),
 *                       declared by the modules (defineModule) and by roles.json;
 *  - role_permissions:  which role has which permission, with the scope own (only its rows) or all;
 *  - tenshi_cache_versions: the version stamps the processes of a cluster compare to know that a
 *                       cache is old ("permissions", "sessions");
 *  - users.role_code gets an index (the roles in use, the guard of the last super admin).
 *
 * The rows (system roles, the roles of roles.json and the permissions of the modules) are seeded at
 * every start, only when they are missing (tenshi/rbac/RbacSeeder.ts). It can run again on a
 * database that already has them (IF NOT EXISTS, INSERT IGNORE).
 */
export class RolesAndPermissions1795478401300 implements MigrationInterface {
    name = "RolesAndPermissions1795478401300";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `roles` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`code` varchar(100) NOT NULL, " +
            "`name` varchar(150) NOT NULL, " +
            "`description` varchar(500) NULL, " +
            "`level` int UNSIGNED NOT NULL DEFAULT '10', " +
            "`system_key` varchar(30) NULL, " +
            "`is_public` tinyint NOT NULL DEFAULT '0', " +
            "`is_default` tinyint NOT NULL DEFAULT '0', " +
            "`organization_id` varchar(36) NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `UQ_roles_code` (`code`), " +
            "UNIQUE INDEX `UQ_roles_system_key` (`system_key`), " +
            "INDEX `IDX_roles_organization` (`organization_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `permissions` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`code` varchar(150) NOT NULL, " +
            "`module` varchar(60) NOT NULL, " +
            "`description` varchar(500) NULL, " +
            "`is_scoped` tinyint NOT NULL DEFAULT '0', " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `UQ_permissions_code` (`code`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `role_permissions` (" +
            "`role_id` int UNSIGNED NOT NULL, " +
            "`permission_id` int UNSIGNED NOT NULL, " +
            "`scope` enum ('own', 'all') NOT NULL DEFAULT 'all', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "INDEX `IDX_role_permissions_permission` (`permission_id`), " +
            "PRIMARY KEY (`role_id`, `permission_id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `tenshi_cache_versions` (" +
            "`name` varchar(60) NOT NULL, " +
            "`version` bigint UNSIGNED NOT NULL DEFAULT 0, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "PRIMARY KEY (`name`)" +
            ") ENGINE=InnoDB");
        await queryRunner.query("INSERT IGNORE INTO `tenshi_cache_versions` (`name`, `version`) VALUES ('permissions', 0), ('sessions', 0)");

        await createIndexIfMissing(queryRunner, "users", "IDX_users_role_code", ["role_code"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await hasIndex(queryRunner, "users", "IDX_users_role_code")) {
            await queryRunner.query("DROP INDEX `IDX_users_role_code` ON `users`");
        }
        await queryRunner.query("DROP TABLE IF EXISTS `tenshi_cache_versions`");
        await queryRunner.query("DROP TABLE IF EXISTS `role_permissions`");
        await queryRunner.query("DROP TABLE IF EXISTS `permissions`");
        await queryRunner.query("DROP TABLE IF EXISTS `roles`");
    }
}
