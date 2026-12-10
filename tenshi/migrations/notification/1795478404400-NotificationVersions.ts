import { MigrationInterface, QueryRunner } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { resolveLanguage } from "tenshi/i18n/Languages";
import { assertMySqlFamily, createIndexIfMissing, hasIndex, quoteIdentifier } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1s (module notification): a template has one version per language. (code, language) is unique instead of code alone.
 *
 *  - Every row stays. A language written in another form becomes its supported code ("es-MX" -> "es", "pt" -> "pt-BR") and a row
 *    without language gets the default one (SERVER.DEFAULT_LANGUAGE).
 *  - user_notifications.notification keeps the code, with an index of its own. It is not a foreign key any more: a code has several
 *    rows, and a foreign key to a column that is not unique is refused by MySQL 8.4 and is not standard SQL.
 *  - GetUserNotifications answers one row per notification of a user: the version of the language of the receiver, else the oldest.
 *  - The WELCOME that nobody edited gets its versions in the other languages of Tenshi (it is a notice of the framework).
 *
 * It can run again.
 */
export class NotificationVersions1795478404400 implements MigrationInterface {
    name = "NotificationVersions1795478404400";

    private static readonly UNIQUE = "IDX_notifications_code_language";
    private static readonly CODE_INDEX = "IDX_user_notifications_notification";
    /** The texts of the WELCOME of the seed (1795478403000) and their versions: [language, subject, message] */
    private static readonly WELCOME: ReadonlyArray<[string, string, string]> = [
        ["es", "Te damos la bienvenida", "¡Te damos la bienvenida! Tu cuenta está lista."],
        ["pt-BR", "Boas-vindas", "Boas-vindas! Sua conta está pronta."],
        ["zh-CN", "欢迎", "欢迎！你的账户已就绪。"],
        ["ja", "ようこそ", "ようこそ！アカウントの準備ができました。"],
    ];

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await this.normalizeLanguages(queryRunner);
        await queryRunner.query("ALTER TABLE `notifications` MODIFY `language` varchar(10) NOT NULL DEFAULT 'en'");

        await createIndexIfMissing(queryRunner, "notifications", NotificationVersions1795478404400.UNIQUE, ["code", "language"], true);
        await createIndexIfMissing(queryRunner, "user_notifications", NotificationVersions1795478404400.CODE_INDEX, ["notification"]);
        await this.dropForeignKeysOfCode(queryRunner);
        await this.dropUniqueOfCodeAlone(queryRunner);

        await this.createProcedure(queryRunner,
            "    INNER JOIN users r ON un.user_receive = r.id\n" +
            "    INNER JOIN notifications n ON n.id = (SELECT v.id FROM notifications v WHERE v.code = un.notification\n" +
            "          ORDER BY v.is_deleted, (BINARY v.language = BINARY COALESCE(r.language, '')) DESC, v.id LIMIT 1)\n");
        await this.addWelcomeVersions(queryRunner);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        // The versions of WELCOME this migration added go away when nobody edited them
        for (const [language, subject, message] of NotificationVersions1795478404400.WELCOME) {
            await queryRunner.query("DELETE FROM `notifications` WHERE `code` = 'WELCOME' AND `language` = ? AND `subject` = ? AND `email_message` = ? " +
                "AND EXISTS (SELECT 1 FROM (SELECT `id` FROM `notifications` WHERE `code` = 'WELCOME' AND `language` = 'en') AS `kept`)", [language, subject, message]);
        }
        const repeated: Array<{ code: string }> = await queryRunner.query("SELECT `code` FROM `notifications` GROUP BY `code` HAVING COUNT(*) > 1 LIMIT 5");
        if (repeated.length > 0) {
            throw new Error(`${this.name}: the code of a notification was unique before, and these have versions in several languages: ` +
                `${repeated.map(row => row.code).join(", ")}. Keep one version of each code and run it again: nothing is deleted for you.`);
        }
        await createIndexIfMissing(queryRunner, "notifications", "IDX_0c57a8028c5392c8226540cc95", ["code"], true);
        // First the index: with it there, the foreign key would use it and it could not be dropped
        await this.dropIndexIfExists(queryRunner, "user_notifications", NotificationVersions1795478404400.CODE_INDEX);
        await queryRunner.query("ALTER TABLE `user_notifications` ADD CONSTRAINT `FK_6d190dbc48ddcda95eddc24d6c8` FOREIGN KEY (`notification`) REFERENCES `notifications`(`code`) ON DELETE NO ACTION ON UPDATE NO ACTION");
        await this.dropIndexIfExists(queryRunner, "notifications", NotificationVersions1795478404400.UNIQUE);
        await queryRunner.query("ALTER TABLE `notifications` MODIFY `language` varchar(10) NULL DEFAULT 'es'");
        await this.createProcedure(queryRunner,
            "    INNER JOIN users r ON un.user_receive = r.id\n" +
            "    INNER JOIN notifications n ON un.notification = n.code\n");
    }

    /** Every row with a supported code, or with the language it had when Tenshi does not know it ("fr"); none without language. */
    private async normalizeLanguages(queryRunner: QueryRunner): Promise<void> {
        const fallback = resolveLanguage(ConfigManager.getInstance().getConfig().SERVER?.DEFAULT_LANGUAGE) ?? "en";
        await queryRunner.query("UPDATE `notifications` SET `language` = ? WHERE `language` IS NULL OR TRIM(`language`) = ''", [fallback]);
        const rows: Array<{ language: string }> = await queryRunner.query("SELECT DISTINCT BINARY `language` AS `language` FROM `notifications`");
        for (const row of rows) {
            const written = String(row.language);
            const resolved = resolveLanguage(written);
            if (resolved === null || resolved === written) continue;
            // IGNORE: a second run can find the version in that language already there, and then the row keeps what it says
            await queryRunner.query("UPDATE IGNORE `notifications` SET `language` = ? WHERE BINARY `language` = ?", [resolved, written]);
        }
    }

    /** The foreign key of user_notifications.notification, whatever its name is (a database of 1.x made its own), with its index. */
    private async dropForeignKeysOfCode(queryRunner: QueryRunner): Promise<void> {
        const keys: Array<{ name: string }> = await queryRunner.query(
            "SELECT CONSTRAINT_NAME AS name FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() " +
            "AND TABLE_NAME = 'user_notifications' AND COLUMN_NAME = 'notification' AND REFERENCED_TABLE_NAME = 'notifications'");
        for (const key of keys) {
            await queryRunner.query(`ALTER TABLE \`user_notifications\` DROP FOREIGN KEY ${quoteIdentifier(key.name)}`);
            await this.dropIndexIfExists(queryRunner, "user_notifications", key.name);
        }
    }

    /** The unique index of the code alone, whatever its name is. */
    private async dropUniqueOfCodeAlone(queryRunner: QueryRunner): Promise<void> {
        const indexes: Array<{ name: string }> = await queryRunner.query(
            "SELECT INDEX_NAME AS name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' " +
            "AND INDEX_NAME <> 'PRIMARY' GROUP BY INDEX_NAME HAVING COUNT(*) = 1 AND MAX(COLUMN_NAME) = 'code'");
        for (const index of indexes) await this.dropIndexIfExists(queryRunner, "notifications", index.name);
    }

    private async dropIndexIfExists(queryRunner: QueryRunner, table: string, index: string): Promise<void> {
        if (await hasIndex(queryRunner, table, index)) {
            await queryRunner.query(`DROP INDEX ${quoteIdentifier(index)} ON ${quoteIdentifier(table)}`);
        }
    }

    private async addWelcomeVersions(queryRunner: QueryRunner): Promise<void> {
        for (const [language, subject, message] of NotificationVersions1795478404400.WELCOME) {
            await queryRunner.query(
                "INSERT IGNORE INTO `notifications` (`code`, `type`, `subject`, `email_message`, `another_message`, `notification_message`, " +
                "`required_send_email`, `text_from_email_message_json`, `email_template`, `action_url`, `language`, `is_system`) " +
                "SELECT `code`, `type`, ?, ?, '', ?, `required_send_email`, 0, `email_template`, `action_url`, ?, 1 FROM `notifications` " +
                "WHERE `code` = 'WELCOME' AND `language` = 'en' AND `is_deleted` = 0 AND `subject` = 'Welcome' " +
                "AND `email_message` = 'Welcome! Your account is ready.' AND `notification_message` = 'Welcome! Your account is ready.'",
                [subject, message, message, language]);
        }
    }

    /** GetUserNotifications with [joins] as the way to the receiver (r) and the template (n). */
    private async createProcedure(queryRunner: QueryRunner, joins: string): Promise<void> {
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
            joins +
            "    LEFT OUTER JOIN users s ON un.user_send = s.id\n" +
            "   WHERE un.is_deleted = 0\n" +
            "     AND (COALESCE(pSenderId, '') = '' OR s.id = pSenderId)\n" +
            "     AND (COALESCE(pReceiverId, '') = '' OR r.id = pReceiverId)\n" +
            "   ORDER BY un.id DESC\n" +
            "   LIMIT pLimit OFFSET pOffset;\n" +
            "END");
    }
}
