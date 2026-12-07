import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The plan a person chose before paying (module billing, table plan_intents): one row per user with the plan code and,
 * optionally, the price. A table of its own (not columns of users): users belongs to the core, and this is data of the
 * module billing that goes away with it. Nothing is deleted; it can run again (IF NOT EXISTS).
 */
export class PlanIntents1795478403750 implements MigrationInterface {
    name = "PlanIntents1795478403750";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `plan_intents` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`plan_code` varchar(50) NOT NULL, " +
            "`price_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_plan_intents_user` (`user_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `plan_intents`");
    }
}
