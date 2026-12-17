import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/** 3.1.25, the reports: report_dashboards, the dashboards a company or a person makes. It can run again. */
export class ReportDashboards1795478404790 implements MigrationInterface {
    name = "ReportDashboards1795478404790";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `report_dashboards` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`space` varchar(120) NOT NULL, " +
            "`scope` varchar(10) NOT NULL, " +
            "`user_id` varchar(100) NULL DEFAULT NULL, " +
            "`title` varchar(80) NOT NULL, " +
            "`description` varchar(160) NOT NULL DEFAULT '', " +
            "`widgets` mediumtext NOT NULL, " +
            "`roles` text NULL DEFAULT NULL, " +
            "`shared_with_clients` tinyint(1) NOT NULL DEFAULT 0, " +
            "`updated_by` varchar(100) NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "PRIMARY KEY (`id`), " +
            "INDEX `IDX_report_dashboards_space_scope` (`space`, `scope`, `user_id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `report_dashboards`");
    }
}
