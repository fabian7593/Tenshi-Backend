import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "@TenshiJS/persistance/MigrationHelpers";

/**
 * The sample module document: the table documents (tenshi/entity/Document.ts).
 *
 * CREATE TABLE IF NOT EXISTS: a database of Tenshi 1.x keeps its table.
 */
export class Documents1795478400110 implements MigrationInterface {
    name = "Documents1795478400110";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `documents` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`title` varchar(350) NOT NULL, " +
            "`code` varchar(500) NOT NULL, " +
            "`file_name` varchar(500) NOT NULL, " +
            "`extension` varchar(10) NOT NULL, " +
            "`action_type` enum ('PROFILE_PICTURE', 'GENERAL_GALLERY', 'PERSONAL_DOCUMENT') NOT NULL DEFAULT 'GENERAL_GALLERY', " +
            "`type` enum ('DOC', 'IMG', 'OTHER') NOT NULL DEFAULT 'IMG', " +
            "`description` varchar(400) NULL, " +
            "`url` varchar(500) NULL, " +
            "`id_for_table` int UNSIGNED NOT NULL, " +
            "`table` varchar(100) NOT NULL DEFAULT 'GENERAL', " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`is_public` tinyint NOT NULL DEFAULT '0', " +
            "`user_id` varchar(500) NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_b5ee64751658da17f074f8884d` (`code`), " +
            "UNIQUE INDEX `IDX_5e61bf9fa826898956beefff72` (`file_name`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `documents`");
    }
}
