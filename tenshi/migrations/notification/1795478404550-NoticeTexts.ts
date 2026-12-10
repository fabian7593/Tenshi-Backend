import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1r.2 (module notification): notifications.customized says which text of a system notice goes out.
 *
 *  - null: a template somebody wrote (and WELCOME): what goes out is always the row.
 *  - 0: a notice the framework sends with its own text (tenshi/data/json/i18n/notices.<language>.json), as it did until now.
 *  - 1: the owner of the SaaS wrote this version: their text goes out.
 *
 * The notices that exist get 0 (what somebody typed in them never went out, so what people receive does not change) and the email they
 * always sent is now what required_send_email says. Nothing is deleted; it can run again.
 */
export class NoticeTexts1795478404550 implements MigrationInterface {
    name = "NoticeTexts1795478404550";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "notifications", "customized", "tinyint NULL");
        await queryRunner.query("UPDATE `notifications` SET `customized` = 0, `required_send_email` = 1 WHERE `is_system` = 1 AND `code` <> 'WELCOME' AND `customized` IS NULL");
    }

    /**
     * The versions the start added (one per language, with the text of Tenshi) go away and each notice keeps its oldest row, as before. A
     * version somebody wrote stays.
     */
    public async down(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        if (!(await queryRunner.hasColumn("notifications", "customized"))) return;
        await queryRunner.query("DELETE n FROM `notifications` n INNER JOIN (SELECT `code`, MIN(`id`) AS `id` FROM `notifications` GROUP BY `code`) AS kept " +
            "ON kept.`code` = n.`code` AND kept.`id` <> n.`id` WHERE n.`customized` = 0");
        await dropColumnIfExists(queryRunner, "notifications", "customized");
    }
}
