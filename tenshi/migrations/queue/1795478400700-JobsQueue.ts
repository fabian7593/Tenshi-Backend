import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The module queue: the durable job queue (table jobs, tenshi/entity/Job.ts), taken with
 * SELECT ... FOR UPDATE SKIP LOCKED (MariaDB 10.6+, MySQL 8).
 *
 * It can run again on a database that already has it (IF NOT EXISTS).
 */
export class JobsQueue1795478400700 implements MigrationInterface {
    name = "JobsQueue1795478400700";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `jobs` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`queue` varchar(50) NOT NULL DEFAULT 'default', " +
            "`type` varchar(100) NOT NULL, " +
            "`payload` mediumtext NOT NULL, " +
            "`status` varchar(20) NOT NULL DEFAULT 'pending', " +
            "`attempts` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`max_attempts` int UNSIGNED NOT NULL DEFAULT '5', " +
            "`run_at` datetime NOT NULL, " +
            "`locked_by` varchar(100) NULL, " +
            "`locked_until` datetime NULL, " +
            "`last_error` text NULL, " +
            "`idempotency_key` varchar(150) NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "`finished_at` datetime NULL, " +
            "INDEX `IDX_jobs_status_run_at` (`status`, `run_at`), " +
            "INDEX `IDX_jobs_type` (`type`), " +
            "UNIQUE INDEX `IDX_jobs_idempotency_key` (`idempotency_key`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `jobs`");
    }
}
