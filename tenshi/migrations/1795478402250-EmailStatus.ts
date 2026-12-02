import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * The delivery state of the emails of each account (Tenshi 2.1): users.email_status is "ok", "unsubscribed", "bounced" or
 * "complained" (see tenshi/services/EmailServices/EmailDelivery.ts), and email_status_updated_at says when it changed.
 * Every account starts "ok".
 *
 * It can run again on a database that already has the columns.
 */
export class EmailStatus1795478402250 implements MigrationInterface {
    name = "EmailStatus1795478402250";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "users", "email_status", "enum('ok','unsubscribed','bounced','complained') NOT NULL DEFAULT 'ok'");
        await addColumnIfMissing(queryRunner, "users", "email_status_updated_at", "datetime NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "users", "email_status_updated_at");
        await dropColumnIfExists(queryRunner, "users", "email_status");
    }
}