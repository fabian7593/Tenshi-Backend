import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.19, what the AI may use: ai_knowledge_policies, one row per space (a company, an agency or a client workspace)
 * that chose its own policy (the others follow AI.KNOWLEDGE.DEFAULTS), and the column knowledge of ai_messages: what
 * an answer used ("sources,general,web"). It can run again.
 */
export class AiKnowledgePolicy1795478404730 implements MigrationInterface {
    name = "AiKnowledgePolicy1795478404730";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_knowledge_policies` (" +
            "`space` varchar(120) NOT NULL, " +
            "`sources_mode` varchar(10) NOT NULL, " +
            "`sources_default` tinyint(1) NOT NULL DEFAULT 1, " +
            "`general_mode` varchar(10) NOT NULL, " +
            "`general_default` tinyint(1) NOT NULL DEFAULT 1, " +
            "`web_mode` varchar(10) NOT NULL, " +
            "`web_default` tinyint(1) NOT NULL DEFAULT 0, " +
            "`updated_by` varchar(100) NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "PRIMARY KEY (`space`)" +
            ") ENGINE=InnoDB");
        const columns: Array<{ Field: string }> = await queryRunner.query("SHOW COLUMNS FROM `ai_messages` LIKE 'knowledge'");
        if (columns.length === 0) {
            await queryRunner.query("ALTER TABLE `ai_messages` ADD `knowledge` varchar(40) NULL DEFAULT NULL");
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const columns: Array<{ Field: string }> = await queryRunner.query("SHOW COLUMNS FROM `ai_messages` LIKE 'knowledge'");
        if (columns.length > 0) await queryRunner.query("ALTER TABLE `ai_messages` DROP COLUMN `knowledge`");
        await queryRunner.query("DROP TABLE IF EXISTS `ai_knowledge_policies`");
    }
}
