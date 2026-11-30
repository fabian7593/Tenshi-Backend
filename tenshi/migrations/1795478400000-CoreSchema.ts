import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily, uuidColumnType } from "tenshi/persistance/MigrationHelpers";

/**
 * Tables of the framework: users and logs (tenshi/entity).
 *
 * CREATE TABLE IF NOT EXISTS: a database of Tenshi 1.x (built by synchronize) keeps its tables and
 * the migration is only recorded. The columns added in 2.0 come in the next core migration.
 */
export class CoreSchema1795478400000 implements MigrationInterface {
    name = "CoreSchema1795478400000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        const uuid = uuidColumnType(queryRunner);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `users` (" +
            "`id` " + uuid + " NOT NULL, " +
            "`card_id` int UNSIGNED NULL, " +
            "`first_name` varchar(250) NOT NULL, " +
            "`last_name` varchar(250) NOT NULL, " +
            "`bio` varchar(500) NULL, " +
            "`email` varchar(250) NOT NULL, " +
            "`user_name` varchar(250) NULL, " +
            "`phone_number` varchar(250) NULL, " +
            "`password` varchar(250) NOT NULL, " +
            "`gender` enum ('M', 'F', 'O') NULL, " +
            "`birth_date` datetime NULL, " +
            "`country_iso_code` varchar(3) NULL, " +
            "`city_name` varchar(200) NULL, " +
            "`postal_code` varchar(50) NULL, " +
            "`role_code` varchar(100) NOT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`is_active_from_email` tinyint NOT NULL DEFAULT '0', " +
            "`account_status` enum ('active', 'pending', 'suspended', 'closed') NOT NULL DEFAULT 'pending', " +
            "`fail_login_number` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`forgot_password_token` varchar(400) NULL, " +
            "`active_register_token` varchar(400) NULL, " +
            "`latitude` decimal(11,8) NULL, " +
            "`longitude` decimal(11,8) NULL, " +
            "`language` varchar(10) NULL DEFAULT 'en', " +
            "`profile_picture_url` varchar(500) NULL, " +
            "`last_login_at` datetime NULL, " +
            "`login_ip_address` varchar(45) NULL, " +
            "`two_factor_enabled` tinyint NOT NULL DEFAULT '0', " +
            "`two_factor_type` enum ('SMS', 'EMAIL', 'TOTP', 'null') NULL, " +
            "`two_factor_secret` varchar(250) NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "`verified_at` datetime NULL, " +
            "UNIQUE INDEX `IDX_97672ac88f789774dd47f7c8be` (`email`), " +
            "UNIQUE INDEX `IDX_074a1f262efaca6aba16f7ed92` (`user_name`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `logs` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`method` varchar(200) NOT NULL, " +
            "`class` varchar(200) NULL, " +
            "`type` varchar(50) NULL, " +
            "`action` varchar(100) NULL, " +
            "`https` int NULL, " +
            "`message` varchar(1000) NOT NULL, " +
            "`data` varchar(2500) NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`user_id` varchar(200) NULL, " +
            "`ip_address` varchar(200) NULL, " +
            "`environment` varchar(200) NULL, " +
            "`platform` varchar(200) NULL, " +
            "`device_information` varchar(1000) NULL, " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `logs`");
        await queryRunner.query("DROP TABLE IF EXISTS `users`");
    }
}
