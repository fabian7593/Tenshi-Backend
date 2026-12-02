import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Refresh token rotation (Tenshi 2.1): user_sessions.refresh_token_hash keeps the SHA-256 of the refresh token the
 * session holds now (never the token). With JWT.REFRESH_TOKEN.ROTATE on, a refresh token whose hash is not this one
 * is an old token used again and the session is closed. The column is null for sessions that started before 2.1.
 *
 * It can run again on a database that already has the column.
 */
export class RefreshTokenRotation1795478402200 implements MigrationInterface {
    name = "RefreshTokenRotation1795478402200";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "user_sessions", "refresh_token_hash", "varchar(64) NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "user_sessions", "refresh_token_hash");
    }
}
