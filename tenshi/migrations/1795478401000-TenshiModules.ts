import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The real state of the modules (Tenshi 2.0): the table tenshi_modules, one row per module
 * (installed, version, dates and whether it has data). See tenshi/entity/TenshiModule.ts.
 */
export class TenshiModules1795478401000 implements MigrationInterface {
    name = "TenshiModules1795478401000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `tenshi_modules` (" +
            "`name` varchar(60) NOT NULL, " +
            "`version` varchar(20) NOT NULL, " +
            "`is_installed` tinyint NOT NULL DEFAULT 0, " +
            "`is_enabled` tinyint NOT NULL DEFAULT 0, " +
            "`has_data` tinyint NOT NULL DEFAULT 0, " +
            "`installed_date` datetime NULL, " +
            "`enabled_date` datetime NULL, " +
            "`disabled_date` datetime NULL, " +
            "`data_deleted_date` datetime NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "PRIMARY KEY (`name`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `tenshi_modules`");
    }
}
