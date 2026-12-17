import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.24, the tasks in cards: ai_tasks, the requests to the AI a company or a person saves, and ai_messages.task, the task a
 * question of the chat came from ({ id, title, values }, JSON), so the conversation shows its title instead of the long text. It
 * can run again.
 */
export class AiTasks1795478404770 implements MigrationInterface {
    name = "AiTasks1795478404770";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_tasks` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`space` varchar(120) NOT NULL, " +
            "`scope` varchar(10) NOT NULL, " +
            "`user_id` varchar(100) NULL DEFAULT NULL, " +
            "`title` varchar(80) NOT NULL, " +
            "`description` varchar(160) NOT NULL DEFAULT '', " +
            "`text` text NOT NULL, " +
            "`uses` varchar(120) NULL DEFAULT NULL, " +
            "`roles` text NULL DEFAULT NULL, " +
            "`shared_with_clients` tinyint(1) NOT NULL DEFAULT 0, " +
            "`updated_by` varchar(100) NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "PRIMARY KEY (`id`), " +
            "INDEX `IDX_ai_tasks_space_scope` (`space`, `scope`, `user_id`)" +
            ") ENGINE=InnoDB");
        await addColumnIfMissing(queryRunner, "ai_messages", "task", "text NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "ai_messages", "task");
        await queryRunner.query("DROP TABLE IF EXISTS `ai_tasks`");
    }
}
