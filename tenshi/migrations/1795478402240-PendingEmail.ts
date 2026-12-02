import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Change of email with confirmation (Tenshi 2.1, POST /me/email): the new address waits in users.pending_email until its
 * link is opened. The link token is never stored, only its SHA-256 hash (pending_email_token_hash), and it expires at
 * pending_email_expires_at.
 *
 * It can run again on a database that already has the columns.
 */
export class PendingEmail1795478402240 implements MigrationInterface {
    name = "PendingEmail1795478402240";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "users", "pending_email", "varchar(250) NULL");
        await addColumnIfMissing(queryRunner, "users", "pending_email_token_hash", "varchar(64) NULL");
        await addColumnIfMissing(queryRunner, "users", "pending_email_expires_at", "datetime NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "users", "pending_email_expires_at");
        await dropColumnIfExists(queryRunner, "users", "pending_email_token_hash");
        await dropColumnIfExists(queryRunner, "users", "pending_email");
    }
}