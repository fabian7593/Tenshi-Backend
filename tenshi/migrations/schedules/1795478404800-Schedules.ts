import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/** 3.1.26: schedules (what runs by itself, for whom and when) and schedule_runs (each time). It can run again. */
export class Schedules1795478404800 implements MigrationInterface {
    name = "Schedules1795478404800";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `schedules` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`space` varchar(120) NOT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`kind` varchar(30) NOT NULL, " +
            "`target_id` varchar(120) NOT NULL, " +
            "`title` varchar(160) NOT NULL, " +
            "`options` text NOT NULL, " +
            "`frequency` varchar(10) NOT NULL, " +
            "`days` varchar(40) NOT NULL DEFAULT '[]', " +
            "`time` varchar(5) NOT NULL, " +
            "`time_zone` varchar(64) NOT NULL, " +
            "`max_credits` int UNSIGNED NULL DEFAULT NULL, " +
            "`email` tinyint(1) NOT NULL DEFAULT 1, " +
            "`active` tinyint(1) NOT NULL DEFAULT 1, " +
            "`off_reason` varchar(20) NULL DEFAULT NULL, " +
            "`failures` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`next_run_at` datetime NOT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "PRIMARY KEY (`id`), " +
            "INDEX `IDX_schedules_due` (`active`, `next_run_at`), " +
            "INDEX `IDX_schedules_person` (`space`, `user_id`)" +
            ") ENGINE=InnoDB");
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `schedule_runs` (" +
            "`id` varchar(36) NOT NULL, " +
            "`schedule_id` int UNSIGNED NOT NULL, " +
            "`status` varchar(10) NOT NULL, " +
            "`reason` varchar(20) NULL DEFAULT NULL, " +
            "`link` varchar(300) NULL DEFAULT NULL, " +
            "`ref` varchar(64) NULL DEFAULT NULL, " +
            "`credits` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`by_hand` tinyint(1) NOT NULL DEFAULT 0, " +
            "`created_date` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), " +
            "`finished_date` datetime NULL DEFAULT NULL, " +
            "PRIMARY KEY (`id`), " +
            "INDEX `IDX_schedule_runs_schedule` (`schedule_id`, `created_date`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `schedule_runs`");
        await queryRunner.query("DROP TABLE IF EXISTS `schedules`");
    }
}
