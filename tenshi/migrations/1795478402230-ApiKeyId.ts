import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Several API keys (Tenshi 2.1, SERVER.API_KEYS): logs.api_key_id and audit_logs.api_key_id keep the id of the key a request
 * used ("web", "ios-app", "main" for SECRET_API_KEY), never its value, so a key that leaks can be found in the history and
 * turned off alone.
 *
 * It can run again on a database that already has the columns.
 */
export class ApiKeyId1795478402230 implements MigrationInterface {
    name = "ApiKeyId1795478402230";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "logs", "api_key_id", "varchar(64) NULL");
        await addColumnIfMissing(queryRunner, "audit_logs", "api_key_id", "varchar(64) NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "audit_logs", "api_key_id");
        await dropColumnIfExists(queryRunner, "logs", "api_key_id");
    }
}
