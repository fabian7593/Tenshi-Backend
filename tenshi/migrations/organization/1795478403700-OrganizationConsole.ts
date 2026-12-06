import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * The platform console of the companies (module organizations): a company can be suspended (status "suspended", with when, why and
 * by whom), and the platform super admin can enter a company as support (table organization_support_visits, the history the company
 * can read). Nothing is deleted: the existing rows stay active. It can run again (it checks each column, the table and the index
 * first; widening an enum keeps every value).
 */
export class OrganizationConsole1795478403700 implements MigrationInterface {
    name = "OrganizationConsole1795478403700";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query("ALTER TABLE `organizations` MODIFY COLUMN `status` enum ('active', 'suspended', 'closed') NOT NULL DEFAULT 'active'");
        await addColumnIfMissing(queryRunner, "organizations", "suspended_at", "datetime NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "suspended_reason", "varchar(500) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "suspended_by", "varchar(100) NULL DEFAULT NULL");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `organization_support_visits` (" +
            "`id` varchar(36) NOT NULL, " +
            "`organization_id` varchar(36) NOT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`reason` varchar(500) NOT NULL, " +
            "`mode` enum ('read', 'write') NOT NULL, " +
            "`started_at` datetime NOT NULL, " +
            "`ends_at` datetime NOT NULL, " +
            "`ended_at` datetime NULL DEFAULT NULL, " +
            "`session_id` varchar(36) NULL DEFAULT NULL, " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
        await createIndexIfMissing(queryRunner, "organization_support_visits", "IDX_support_visits_organization", ["organization_id", "started_at"]);
        await createIndexIfMissing(queryRunner, "organization_support_visits", "IDX_support_visits_user", ["user_id", "ended_at"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `organization_support_visits`");
        await dropColumnIfExists(queryRunner, "organizations", "suspended_by");
        await dropColumnIfExists(queryRunner, "organizations", "suspended_reason");
        await dropColumnIfExists(queryRunner, "organizations", "suspended_at");
        // A suspended company goes back to active before the enum shrinks (the value did not exist before this migration)
        await queryRunner.query("UPDATE `organizations` SET `status` = 'active' WHERE `status` = 'suspended'");
        await queryRunner.query("ALTER TABLE `organizations` MODIFY COLUMN `status` enum ('active', 'closed') NOT NULL DEFAULT 'active'");
    }
}
