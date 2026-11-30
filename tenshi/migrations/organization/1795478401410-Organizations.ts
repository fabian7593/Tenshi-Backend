import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "@TenshiJS/persistance/MigrationHelpers";

/**
 * The module organizations (multi-tenant): the tables organizations, organization_members
 * and organization_invitations (tenshi/entity/Organization*.ts).
 *
 * The module is a core one: these tables exist in every installation, also in single mode (empty
 * there), so the schema is the same in both modes and moving to multi-tenant only moves data
 * (npm run tenancy:to-multi). CREATE TABLE IF NOT EXISTS: it can run again.
 */
export class Organizations1795478401410 implements MigrationInterface {
    name = "Organizations1795478401410";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `organizations` (" +
            "`id` varchar(36) NOT NULL, " +
            "`name` varchar(150) NOT NULL, " +
            "`status` enum ('active', 'closed') NOT NULL DEFAULT 'active', " +
            "`created_by` varchar(100) NULL, " +
            "`closed_date` datetime NULL, " +
            "`closed_by` varchar(100) NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "INDEX `IDX_organizations_status` (`status`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `organization_members` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`organization_id` varchar(36) NOT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`role_code` varchar(100) NOT NULL, " +
            "`status` enum ('active', 'suspended', 'removed') NOT NULL DEFAULT 'active', " +
            "`added_by` varchar(100) NULL, " +
            "`last_used_at` datetime NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `UQ_organization_members_user` (`organization_id`, `user_id`), " +
            "INDEX `IDX_organization_members_user` (`user_id`, `status`), " +
            "INDEX `IDX_organization_members_role` (`organization_id`, `role_code`, `status`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `organization_invitations` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`organization_id` varchar(36) NOT NULL, " +
            "`email` varchar(250) NOT NULL, " +
            "`role_code` varchar(100) NOT NULL, " +
            "`token_hash` varchar(64) NOT NULL, " +
            "`status` enum ('pending', 'accepted', 'revoked') NOT NULL DEFAULT 'pending', " +
            "`expires_at` datetime NOT NULL, " +
            "`invited_by` varchar(100) NULL, " +
            "`accepted_by` varchar(100) NULL, " +
            "`accepted_date` datetime NULL, " +
            "`revoked_by` varchar(100) NULL, " +
            "`revoked_date` datetime NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `UQ_organization_invitations_token` (`token_hash`), " +
            "INDEX `IDX_organization_invitations_organization` (`organization_id`, `status`), " +
            "INDEX `IDX_organization_invitations_email` (`email`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `organization_invitations`");
        await queryRunner.query("DROP TABLE IF EXISTS `organization_members`");
        await queryRunner.query("DROP TABLE IF EXISTS `organizations`");
    }
}
