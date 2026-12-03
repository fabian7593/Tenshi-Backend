import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * Notifications 2.1: `type` stops being an enum (the allowed types now come from NOTIFICATIONS.TYPES in
 * the configuration) and `is_system` marks the notifications the framework needs, which cannot be deleted.
 *
 * Data is kept: the enum values become the same text. It can run again (it checks the column first).
 */
export class NotificationTypesAndSystem1795478402260 implements MigrationInterface {
    name = "NotificationTypesAndSystem1795478402260";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query("ALTER TABLE `notifications` MODIFY `type` varchar(40) NOT NULL DEFAULT 'GENERAL'");

        if (!(await queryRunner.hasColumn("notifications", "is_system"))) {
            await queryRunner.query("ALTER TABLE `notifications` ADD `is_system` tinyint NOT NULL DEFAULT '0'");
        }
        // The notification the framework sends by itself (the welcome of a new user)
        await queryRunner.query("UPDATE `notifications` SET `is_system` = 1 WHERE `code` = 'WELCOME'");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.hasColumn("notifications", "is_system")) {
            await queryRunner.query("ALTER TABLE `notifications` DROP COLUMN `is_system`");
        }
        // A type the old enum did not know becomes GENERAL (the only way to keep the row)
        await queryRunner.query(
            "UPDATE `notifications` SET `type` = 'GENERAL' WHERE `type` NOT IN ('APPOINTMENT', 'APPOINTMENT_CREDIT', 'GENERAL', 'SYSTEM')");
        await queryRunner.query(
            "ALTER TABLE `notifications` MODIFY `type` enum ('APPOINTMENT', 'APPOINTMENT_CREDIT', 'GENERAL', 'SYSTEM') NOT NULL DEFAULT 'GENERAL'");
    }
}
