import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.21, the rules of a company: ai_rules, one row per space (a company, an agency or a client workspace) that wrote its own
 * rules (the others follow AI.RULES.DEFAULTS), and ai_stopped_questions, the questions and answers the rules stopped: the
 * rule, the person and the date, never the text. It can run again.
 */
export class AiRules1795478404740 implements MigrationInterface {
    name = "AiRules1795478404740";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_rules` (" +
            "`space` varchar(120) NOT NULL, " +
            "`business` varchar(300) NOT NULL DEFAULT '', " +
            "`competitors` text NULL, " +
            "`speak_well` tinyint(1) NOT NULL DEFAULT 1, " +
            "`forbidden_topics` text NULL, " +
            "`blocked_words` text NULL, " +
            "`no_promises` tinyint(1) NOT NULL DEFAULT 1, " +
            "`harmful` varchar(10) NOT NULL DEFAULT 'standard', " +
            "`message` varchar(300) NOT NULL DEFAULT '', " +
            "`shared_with_clients` tinyint(1) NOT NULL DEFAULT 0, " +
            "`updated_by` varchar(100) NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "PRIMARY KEY (`space`)" +
            ") ENGINE=InnoDB");
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_stopped_questions` (" +
            "`id` bigint unsigned NOT NULL AUTO_INCREMENT, " +
            "`space` varchar(120) NOT NULL, " +
            "`user_id` varchar(100) NULL DEFAULT NULL, " +
            "`rule` varchar(30) NOT NULL, " +
            "`detail` varchar(120) NULL DEFAULT NULL, " +
            "`stage` varchar(10) NOT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "PRIMARY KEY (`id`), " +
            "KEY `IDX_ai_stopped_questions_space_date` (`space`, `created_date`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `ai_stopped_questions`");
        await queryRunner.query("DROP TABLE IF EXISTS `ai_rules`");
    }
}
