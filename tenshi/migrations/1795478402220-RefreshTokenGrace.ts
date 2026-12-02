import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * The grace window of the refresh token rotation (Tenshi 2.1, JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS): two instances of a
 * web may refresh the same token at the same moment. user_sessions keeps, for a few seconds, the hash of the token that
 * was just replaced, when, and its successor ENCRYPTED (never the token), so the second refresh gets the same successor
 * instead of closing the session.
 *
 * It can run again on a database that already has the columns.
 */
export class RefreshTokenGrace1795478402220 implements MigrationInterface {
    name = "RefreshTokenGrace1795478402220";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "user_sessions", "previous_refresh_hash", "varchar(64) NULL");
        await addColumnIfMissing(queryRunner, "user_sessions", "refresh_rotated_at", "datetime NULL");
        await addColumnIfMissing(queryRunner, "user_sessions", "refresh_successor", "text NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "user_sessions", "refresh_successor");
        await dropColumnIfExists(queryRunner, "user_sessions", "refresh_rotated_at");
        await dropColumnIfExists(queryRunner, "user_sessions", "previous_refresh_hash");
    }
}
