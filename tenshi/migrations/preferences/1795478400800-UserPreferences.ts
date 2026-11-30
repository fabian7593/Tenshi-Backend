import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The module preferences: the settings each user changed (language, theme, notification
 * channels...), table user_preferences (tenshi/entity/UserPreference.ts).
 *
 * It can run again on a database that already has it (IF NOT EXISTS).
 */
export class UserPreferences1795478400800 implements MigrationInterface {
    name = "UserPreferences1795478400800";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `user_preferences` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`pref_key` varchar(100) NOT NULL, " +
            "`value` text NOT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_user_preferences_user_key` (`user_id`, `pref_key`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `user_preferences`");
    }
}
