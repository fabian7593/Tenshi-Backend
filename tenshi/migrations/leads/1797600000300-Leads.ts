import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "@TenshiJS/persistance/MigrationHelpers";

/** Module leads: the people who left their email on the landing page. It can run again. */
export class Leads1797600000300 implements MigrationInterface {
    name = "Leads1797600000300";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `leads` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`kind` varchar(20) NOT NULL, " +
            "`email` varchar(254) NOT NULL, " +
            "`name` varchar(120) NULL DEFAULT NULL, " +
            "`company` varchar(120) NULL DEFAULT NULL, " +
            "`message` text NULL DEFAULT NULL, " +
            "`language` varchar(10) NULL DEFAULT NULL, " +
            "`status` varchar(20) NOT NULL DEFAULT 'new', " +
            "`notes` text NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "PRIMARY KEY (`id`), " +
            "INDEX `IDX_leads_email` (`email`), " +
            "INDEX `IDX_leads_kind_created` (`kind`, `created_date`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `leads`");
    }
}
