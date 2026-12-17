import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 3.1.27 (module credits): what was already told about the credits. credit_wallets.exhausted_notified_at: who pays knows that they ran
 * out (empty again when credits come in). credit_lots.expiry_notified_at: the owner knows that the credits it bought expire soon.
 * It can run again (only what is missing is added).
 */
export class CreditNotices1795478404840 implements MigrationInterface {
    name = "CreditNotices1795478404840";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "credit_wallets", "exhausted_notified_at", "datetime NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "credit_lots", "expiry_notified_at", "datetime NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "credit_lots", "expiry_notified_at");
        await dropColumnIfExists(queryRunner, "credit_wallets", "exhausted_notified_at");
    }
}
