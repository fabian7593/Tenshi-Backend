import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex } from "tenshi/persistance/MigrationHelpers";

/**
 * The sessions of the users and the security audit (Tenshi 2.0):
 *
 *  - user_sessions: one row per login (password, social login, with or without 2FA): when it
 *    started and ended, its last activity, the IP, the user agent and the device, and why it
 *    ended (logout, revoked by the user or an administrator, password reset...). The JWT carries
 *    its id (claim "sid"), so one session can be closed alone. The login report reads it;
 *  - audit_logs.is_security: 1 for the security events, which are always written (even with
 *    AUDIT.ENABLED=false) and kept for AUDIT.SECURITY_RETENTION_DAYS.
 *
 * It can run again on a database that already has them (IF NOT EXISTS, columns only when missing).
 */
export class UserSessions1795478401310 implements MigrationInterface {
    name = "UserSessions1795478401310";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `user_sessions` (" +
            "`id` varchar(36) NOT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`method` varchar(20) NOT NULL, " +
            "`provider` varchar(30) NULL, " +
            "`two_factor` tinyint NOT NULL DEFAULT '0', " +
            "`ip_address` varchar(45) NULL, " +
            "`user_agent` varchar(500) NULL, " +
            "`device` varchar(200) NULL, " +
            "`started_at` datetime NOT NULL, " +
            "`last_activity_at` datetime NOT NULL, " +
            "`expires_at` datetime NOT NULL, " +
            "`ended_at` datetime NULL, " +
            "`end_reason` varchar(30) NULL, " +
            "`ended_by` varchar(100) NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "INDEX `IDX_user_sessions_user` (`user_id`, `started_at`), " +
            "INDEX `IDX_user_sessions_started` (`started_at`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await addColumnIfMissing(queryRunner, "audit_logs", "is_security", "tinyint NOT NULL DEFAULT '0'");
        await createIndexIfMissing(queryRunner, "audit_logs", "IDX_audit_logs_security", ["is_security", "created_date"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await hasIndex(queryRunner, "audit_logs", "IDX_audit_logs_security")) {
            await queryRunner.query("DROP INDEX `IDX_audit_logs_security` ON `audit_logs`");
        }
        await dropColumnIfExists(queryRunner, "audit_logs", "is_security");
        await queryRunner.query("DROP TABLE IF EXISTS `user_sessions`");
    }
}
