import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * State shared by every process of a cluster (Tenshi 2.0):
 *  - users.locked_until: the account lock after too many wrong passwords unlocks by itself;
 *  - users.sessions_valid_after: tokens signed before it are refused (close every session,
 *    password reset);
 *  - tenshi_revoked_tokens: the tokens closed by a logout (by hash, until they expire);
 *  - tenshi_rate_limits: the counters of SERVER.RATE_LIMIT.STORE = "database"
 *    (the table layout of rate-limiter-flexible's MySQL store).
 */
export class SessionsAndRateLimits1795478400200 implements MigrationInterface {
    name = "SessionsAndRateLimits1795478400200";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await addColumnIfMissing(queryRunner, "users", "locked_until", "datetime NULL");
        await addColumnIfMissing(queryRunner, "users", "sessions_valid_after", "bigint UNSIGNED NULL");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `tenshi_revoked_tokens` (" +
            "`token_hash` char(64) NOT NULL, " +
            "`user_id` varchar(100) NULL, " +
            "`expires_at` bigint UNSIGNED NOT NULL, " +
            "`revoked_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "PRIMARY KEY (`token_hash`), " +
            "INDEX `IDX_tenshi_revoked_tokens_expires_at` (`expires_at`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `tenshi_rate_limits` (" +
            "`key` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, " +
            "`points` int NOT NULL DEFAULT 0, " +
            "`expire` bigint UNSIGNED NULL, " +
            "PRIMARY KEY (`key`), " +
            "INDEX `IDX_tenshi_rate_limits_expire` (`expire`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `tenshi_rate_limits`");
        await queryRunner.query("DROP TABLE IF EXISTS `tenshi_revoked_tokens`");
        await dropColumnIfExists(queryRunner, "users", "sessions_valid_after");
        await dropColumnIfExists(queryRunner, "users", "locked_until");
    }
}
