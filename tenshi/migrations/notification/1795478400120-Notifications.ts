import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily, uuidColumnType } from "@TenshiJS/persistance/MigrationHelpers";

/**
 * The sample module notification: the tables notifications and user_notifications
 * (tenshi/entity/Notification.ts and UserNotification.ts) and the stored procedure
 * GetUserNotifications of UserNotificationController (parameters only, never pasted values).
 *
 * CREATE TABLE IF NOT EXISTS: a database of Tenshi 1.x keeps its tables; the foreign keys are only
 * added to a table this migration created.
 */
export class Notifications1795478400120 implements MigrationInterface {
    name = "Notifications1795478400120";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        const uuid = uuidColumnType(queryRunner);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `notifications` (" +
            "`id` int NOT NULL AUTO_INCREMENT, " +
            "`code` varchar(60) NOT NULL, " +
            "`type` enum ('APPOINTMENT', 'APPOINTMENT_CREDIT', 'GENERAL', 'SYSTEM') NOT NULL DEFAULT 'GENERAL', " +
            "`subject` varchar(100) CHARACTER SET \"utf8mb4\" COLLATE \"utf8mb4_unicode_ci\" NOT NULL, " +
            "`email_message` varchar(800) CHARACTER SET \"utf8mb4\" COLLATE \"utf8mb4_unicode_ci\" NOT NULL, " +
            "`another_message` varchar(800) CHARACTER SET \"utf8mb4\" COLLATE \"utf8mb4_unicode_ci\" NOT NULL, " +
            "`notification_message` varchar(800) CHARACTER SET \"utf8mb4\" COLLATE \"utf8mb4_unicode_ci\" NOT NULL, " +
            "`required_send_email` tinyint NOT NULL DEFAULT '0', " +
            "`text_from_email_message_json` tinyint NOT NULL DEFAULT '0', " +
            "`email_template` varchar(100) NULL, " +
            "`action_url` varchar(800) CHARACTER SET \"utf8mb4\" COLLATE \"utf8mb4_unicode_ci\" NULL, " +
            "`action_text` varchar(400) CHARACTER SET \"utf8mb4\" COLLATE \"utf8mb4_unicode_ci\" NULL, " +
            "`language` varchar(10) NULL DEFAULT 'es', " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_0c57a8028c5392c8226540cc95` (`code`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        const newUserNotifications = !(await queryRunner.hasTable("user_notifications"));
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `user_notifications` (" +
            "`id` int NOT NULL AUTO_INCREMENT, " +
            "`subject` varchar(100) CHARACTER SET \"utf8mb4\" COLLATE \"utf8mb4_unicode_ci\" NOT NULL, " +
            "`email_message` varchar(800) CHARACTER SET \"utf8mb4\" COLLATE \"utf8mb4_unicode_ci\" NOT NULL, " +
            "`another_message` varchar(800) CHARACTER SET \"utf8mb4\" COLLATE \"utf8mb4_unicode_ci\" NOT NULL, " +
            "`notification_message` varchar(800) CHARACTER SET \"utf8mb4\" COLLATE \"utf8mb4_unicode_ci\" NOT NULL, " +
            "`payload` json NULL, " +
            "`is_read` tinyint NOT NULL DEFAULT '0', " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`notification` varchar(60) NULL, " +
            "`user_send` " + uuid + " NULL, " +
            "`user_receive` " + uuid + " NULL, " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        if (newUserNotifications) {
            await queryRunner.query("ALTER TABLE `user_notifications` ADD CONSTRAINT `FK_6d190dbc48ddcda95eddc24d6c8` FOREIGN KEY (`notification`) REFERENCES `notifications`(`code`) ON DELETE NO ACTION ON UPDATE NO ACTION");
            await queryRunner.query("ALTER TABLE `user_notifications` ADD CONSTRAINT `FK_87e0beccde9f50beefd30248d0e` FOREIGN KEY (`user_send`) REFERENCES `users`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION");
            await queryRunner.query("ALTER TABLE `user_notifications` ADD CONSTRAINT `FK_7c631bd2d505e7a297b5a729dc0` FOREIGN KEY (`user_receive`) REFERENCES `users`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION");
        }

        await queryRunner.query("DROP PROCEDURE IF EXISTS `GetUserNotifications`");
        await queryRunner.query(
            "CREATE PROCEDURE `GetUserNotifications`(" +
            " IN pSenderId VARCHAR(250), IN pReceiverId VARCHAR(250), IN pPageSize INT, IN pPageNumber INT)\n" +
            "BEGIN\n" +
            "  DECLARE pOffset INT DEFAULT 0;\n" +
            "  DECLARE pLimit INT DEFAULT 50000;\n" +
            "  IF (pPageSize IS NOT NULL AND pPageSize <> 0) AND (pPageNumber IS NOT NULL AND pPageNumber <> 0) THEN\n" +
            "    SET pOffset = (pPageNumber - 1) * pPageSize;\n" +
            "    SET pLimit = pPageSize;\n" +
            "  END IF;\n" +
            "  SELECT un.id, un.created_date AS notification_date, un.is_read,\n" +
            "         n.code AS notification_code, n.subject AS notification_subject,\n" +
            "         n.email_message AS notification_message, n.another_message AS notification_another_message,\n" +
            "         n.required_send_email, n.text_from_email_message_json, n.action_url, n.email_template,\n" +
            "         n.action_text, n.language,\n" +
            "         s.id AS sender_id, s.email AS sender_email, r.id AS receiver_id, r.email AS receiver_email\n" +
            "    FROM user_notifications un\n" +
            "    INNER JOIN notifications n ON un.notification = n.code\n" +
            "    LEFT OUTER JOIN users s ON un.user_send = s.id\n" +
            "    INNER JOIN users r ON un.user_receive = r.id\n" +
            "   WHERE un.is_deleted = 0\n" +
            "     AND (COALESCE(pSenderId, '') = '' OR s.id = pSenderId)\n" +
            "     AND (COALESCE(pReceiverId, '') = '' OR r.id = pReceiverId)\n" +
            "   ORDER BY un.id DESC\n" +
            "   LIMIT pLimit OFFSET pOffset;\n" +
            "END");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP PROCEDURE IF EXISTS `GetUserNotifications`");
        await queryRunner.query("DROP TABLE IF EXISTS `user_notifications`");
        await queryRunner.query("DROP TABLE IF EXISTS `notifications`");
    }
}
