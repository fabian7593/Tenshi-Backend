import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/** Phase 4 (step 6): email_announcements, the announcements the super admin sends by email. It can run again. */
export class EmailAnnouncements1797400000000 implements MigrationInterface {
    name = "EmailAnnouncements1797400000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `email_announcements` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`texts` text NOT NULL, " +
            "`audience` varchar(20) NOT NULL, " +
            "`audience_ids` text NOT NULL, " +
            "`status` varchar(10) NOT NULL DEFAULT 'queued', " +
            "`recipients` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`sent` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`resume_after` varchar(100) NULL DEFAULT NULL, " +
            "`created_by` varchar(100) NOT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`finished_date` datetime NULL DEFAULT NULL, " +
            "PRIMARY KEY (`id`), " +
            "INDEX `IDX_email_announcements_created` (`created_date`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `email_announcements`");
    }
}
