import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists } from "@TenshiJS/persistance/MigrationHelpers";

/**
 * The agency shape (module organizations, 2.1l.2): organizations.parent_id (the agency a client workspace belongs to; null for a normal
 * company or an agency), transferred_at and collaborator_role (a workspace handed over to its client), billing_mode (who pays for the workspace, fixed when it is made), and the tables of the access of
 * the agency team: organization_agency_rules (the role of the agency -> the role in the workspaces) and organization_client_assignments
 * (the person -> the workspace). Nothing is deleted, no row of an existing company changes (parent_id starts null), and it can run again.
 */
export class OrganizationAgency1795478403900 implements MigrationInterface {
    name = "OrganizationAgency1795478403900";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "organizations", "parent_id", "varchar(36) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "transferred_at", "datetime NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "collaborator_role", "varchar(100) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "billing_mode", "varchar(10) NULL DEFAULT NULL");
        await createIndexIfMissing(queryRunner, "organizations", "IDX_organizations_parent", ["parent_id"]);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `organization_agency_rules` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`agency_id` varchar(36) NOT NULL, " +
            "`agency_role_code` varchar(100) NOT NULL, " +
            "`client_role_code` varchar(100) NOT NULL, " +
            "`scope` enum ('all', 'assigned') NOT NULL DEFAULT 'assigned', " +
            "`updated_by` varchar(100) NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `UQ_agency_rules_role` (`agency_id`, `agency_role_code`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `organization_client_assignments` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`agency_id` varchar(36) NOT NULL, " +
            "`client_id` varchar(36) NOT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`assigned_by` varchar(100) NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `UQ_client_assignments_pair` (`client_id`, `user_id`), " +
            "INDEX `IDX_client_assignments_agency` (`agency_id`, `user_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `organization_client_assignments`");
        await queryRunner.query("DROP TABLE IF EXISTS `organization_agency_rules`");
        await dropColumnIfExists(queryRunner, "organizations", "billing_mode");
        await dropColumnIfExists(queryRunner, "organizations", "collaborator_role");
        await dropColumnIfExists(queryRunner, "organizations", "transferred_at");
        // The index goes with its column
        await dropColumnIfExists(queryRunner, "organizations", "parent_id");
    }
}
