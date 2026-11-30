import { MigrationInterface, QueryRunner } from "typeorm";
import {
    addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex,
} from "tenshi/persistance/MigrationHelpers";

/**
 * No double charges:
 *  - payments.request_hash: the SHA-256 of what was asked with an Idempotency-Key, so the same key
 *    with another request is refused (422) instead of answering the first payment in silence;
 *  - refunds.idempotency_key (unique) and refunds.request_hash: a refund needs an Idempotency-Key too,
 *    and the same key never creates a second refund.
 *
 * On a database created after 2.0 the columns already exist (Payments1795478400820): nothing changes.
 */
export class PaymentIdempotency1795478401100 implements MigrationInterface {
    name = "PaymentIdempotency1795478401100";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "payments", "request_hash", "char(64) NULL");
        await addColumnIfMissing(queryRunner, "refunds", "idempotency_key", "varchar(150) NULL");
        await addColumnIfMissing(queryRunner, "refunds", "request_hash", "char(64) NULL");
        await createIndexIfMissing(queryRunner, "refunds", "IDX_refunds_idempotency_key", ["idempotency_key"], true);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await hasIndex(queryRunner, "refunds", "IDX_refunds_idempotency_key")) {
            await queryRunner.query("DROP INDEX `IDX_refunds_idempotency_key` ON `refunds`");
        }
        await dropColumnIfExists(queryRunner, "refunds", "request_hash");
        await dropColumnIfExists(queryRunner, "refunds", "idempotency_key");
        await dropColumnIfExists(queryRunner, "payments", "request_hash");
    }
}
