import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.17, the instructions of the chat: ai_instructions, one row per space (a company, an agency or a client
 * workspace) or per person. Nobody has instructions until they write them. It can run again.
 */
export class AiInstructions1795478404710 implements MigrationInterface {
    name = "AiInstructions1795478404710";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_instructions` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`scope` varchar(10) NOT NULL, " +
            "`subject` varchar(120) NOT NULL, " +
            "`text` text NOT NULL, " +
            "`shared_with_clients` tinyint(1) NOT NULL DEFAULT 0, " +
            "`updated_by` varchar(100) NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_ai_instructions_scope_subject` (`scope`, `subject`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `ai_instructions`");
    }
}
