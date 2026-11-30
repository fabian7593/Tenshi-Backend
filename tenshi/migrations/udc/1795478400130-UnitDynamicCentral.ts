import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "@TenshiJS/persistance/MigrationHelpers";

/**
 * The module udc: the simple lists of the application (table units_dynamic_central,
 * tenshi/entity/UnitDynamicCentral.ts). Its type is one of the types the modules declare and
 * UDC.TYPES; metadata holds optional extra data as JSON.
 *
 * CREATE TABLE IF NOT EXISTS: a database of Tenshi 1.x keeps its table (UdcTypesAndMetadata1795478401200
 * brings it to this shape).
 */
export class UnitDynamicCentral1795478400130 implements MigrationInterface {
    name = "UnitDynamicCentral1795478400130";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `units_dynamic_central` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`code` varchar(100) NOT NULL, " +
            "`name` varchar(100) NOT NULL, " +
            "`type` varchar(100) NULL, " +
            "`description` varchar(400) NULL, " +
            "`value1` varchar(300) NULL, " +
            "`value2` varchar(300) NULL, " +
            "`father_code` varchar(200) NULL, " +
            "`country_iso_code` varchar(3) NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`user_id` varchar(300) NULL, " +
            "`user_updated_id` int UNSIGNED NULL, " +
            "`metadata` json NULL, " +
            "UNIQUE INDEX `IDX_4d356d81c29bfee1594e82982d` (`code`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `units_dynamic_central`");
    }
}
