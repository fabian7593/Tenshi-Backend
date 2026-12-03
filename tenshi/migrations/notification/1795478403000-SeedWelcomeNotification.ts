import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * Notifications 2.1h: the notification WELCOME (the one the framework sends to every new user, see
 * WelcomeNotificationSubscriber) exists in every database, marked is_system.
 *
 * Until now nobody created it, so the subscriber did nothing until an admin added it by hand. It can
 * run again: it inserts the row only when no row has the code (a WELCOME the project already has, edited
 * or not, is kept as it is) and it marks it is_system either way. The email stays off (required_send_email = 0).
 */
export class SeedWelcomeNotification1795478403000 implements MigrationInterface {
    name = "SeedWelcomeNotification1795478403000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        const found = await queryRunner.query("SELECT `id` FROM `notifications` WHERE `code` = 'WELCOME' LIMIT 1");
        if (found.length === 0) {
            await queryRunner.query(
                "INSERT INTO `notifications` (`code`, `type`, `subject`, `email_message`, `another_message`, `notification_message`, " +
                "`required_send_email`, `text_from_email_message_json`, `language`, `is_system`) VALUES (?, 'SYSTEM', ?, ?, '', ?, 0, 0, 'en', 1)",
                ["WELCOME", "Welcome", "Welcome! Your account is ready.", "Welcome! Your account is ready."]);
        }
        await queryRunner.query("UPDATE `notifications` SET `is_system` = 1 WHERE `code` = 'WELCOME'");
    }

    public async down(): Promise<void> {
        // The row may have been edited by the project and other rows (user_notifications) point to its code: it stays.
    }
}
