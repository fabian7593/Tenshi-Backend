import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Module credits: the clients of an agency use the credits of the agency (TENANCY.SUB_ACCOUNT_CREDITS), and the free plan gives its own.
 *
 * used_by_organization_id (credit_reservations, credit_ledger): the client workspace that used credits of the wallet of its agency; null = the
 * owner of the wallet used them. credit_wallets.low_notified_at: who pays knows that most of the credits are used (empty again when credits
 * come in). credit_wallets.free_until: the month of the free plan that was already looked at ends here, so it never gives twice.
 * It can run again (only what is missing is added).
 */
export class CreditAgencyClients1797600000000 implements MigrationInterface {
    name = "CreditAgencyClients1797600000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "credit_reservations", "used_by_organization_id", "varchar(36) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "credit_ledger", "used_by_organization_id", "varchar(36) NULL DEFAULT NULL");
        await createIndexIfMissing(queryRunner, "credit_ledger", "IDX_credit_ledger_used_by", ["used_by_organization_id"]);
        await addColumnIfMissing(queryRunner, "credit_wallets", "low_notified_at", "datetime NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "credit_wallets", "free_until", "datetime NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "credit_wallets", "free_until");
        await dropColumnIfExists(queryRunner, "credit_wallets", "low_notified_at");
        // Its index goes with the column
        await dropColumnIfExists(queryRunner, "credit_ledger", "used_by_organization_id");
        await dropColumnIfExists(queryRunner, "credit_reservations", "used_by_organization_id");
    }
}
