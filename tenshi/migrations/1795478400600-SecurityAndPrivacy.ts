import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Security and privacy of the core (Tenshi 2c): the tables of 2FA, the tickets of the logins, the audit and the consents.
 * (The linked accounts of the social login, oauth_identities, belong to the module oauth:
 * tenshi/migrations/oauth.)
 *  - auth_tickets:              short-lived single-use values of the login flows (OAuth state,
 *                               exchange codes, 2FA challenges), by hash, shared by the cluster;
 *  - two_factor_recovery_codes: the recovery codes of 2FA (by hash);
 *  - audit_logs:                who did what, when, from where (sensitive values masked);
 *  - consents:                  the consents of each user, with version and revocation;
 *  - users.two_factor_last_step: the last TOTP step accepted (a code never works twice);
 *  - users.has_password:        0 for accounts created by a social login.
 *
 * It can run again on a database that already has them (IF NOT EXISTS, columns only when missing).
 */
export class SecurityAndPrivacy1795478400600 implements MigrationInterface {
    name = "SecurityAndPrivacy1795478400600";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await addColumnIfMissing(queryRunner, "users", "two_factor_last_step", "bigint UNSIGNED NULL");
        await addColumnIfMissing(queryRunner, "users", "has_password", "tinyint NOT NULL DEFAULT '1'");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `auth_tickets` (" +
            "`token_hash` char(64) NOT NULL, " +
            "`kind` varchar(30) NOT NULL, " +
            "`user_id` varchar(100) NULL, " +
            "`payload` text NULL, " +
            "`attempts` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`expires_at` datetime NOT NULL, " +
            "`used_at` datetime NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "INDEX `IDX_auth_tickets_expires` (`expires_at`), " +
            "INDEX `IDX_auth_tickets_user` (`user_id`), " +
            "PRIMARY KEY (`token_hash`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `two_factor_recovery_codes` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`code_hash` char(64) NOT NULL, " +
            "`used_at` datetime NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "INDEX `IDX_two_factor_recovery_codes_user` (`user_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `audit_logs` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`actor_id` varchar(100) NULL, " +
            "`actor_role` varchar(100) NULL, " +
            "`action` varchar(60) NOT NULL, " +
            "`entity` varchar(100) NULL, " +
            "`entity_id` varchar(100) NULL, " +
            "`changes` text NULL, " +
            "`ip_address` varchar(45) NULL, " +
            "`request_id` varchar(64) NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "INDEX `IDX_audit_logs_created` (`created_date`), " +
            "INDEX `IDX_audit_logs_actor` (`actor_id`, `created_date`), " +
            "INDEX `IDX_audit_logs_entity` (`entity`, `entity_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `consents` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`type` varchar(50) NOT NULL, " +
            "`version` varchar(50) NOT NULL, " +
            "`granted_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`revoked_at` datetime NULL, " +
            "`ip_address` varchar(45) NULL, " +
            "INDEX `IDX_consents_user_type` (`user_id`, `type`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `consents`");
        await queryRunner.query("DROP TABLE IF EXISTS `audit_logs`");
        await queryRunner.query("DROP TABLE IF EXISTS `two_factor_recovery_codes`");
        await queryRunner.query("DROP TABLE IF EXISTS `auth_tickets`");
        await dropColumnIfExists(queryRunner, "users", "has_password");
        await dropColumnIfExists(queryRunner, "users", "two_factor_last_step");
    }
}
