import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The table of the tenant test entity (test/support/entities/TestTenantNote.ts), only in the test
 * databases: the multi-tenant suites check the filter of GenericRepository on it.
 */
export class TestTenantTables1795478401450 implements MigrationInterface {
    name = "TestTenantTables1795478401450";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `tenshi_test_tenant_notes` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, `code` varchar(100) NOT NULL, `title` varchar(200) NOT NULL, " +
            "`tenant_id` varchar(36) NULL, `user_id` varchar(100) NULL, `is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "INDEX `IDX_tenshi_test_tenant_notes_tenant` (`tenant_id`), PRIMARY KEY (`id`)) ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `tenshi_test_tenant_notes`");
    }
}
