import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily, createIndexIfMissing, hasIndex, quoteIdentifier } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1o (module payments): indexes for the revenue of the business metrics (GET /subscriptions/metrics adds what was charged by
 * the date the payment succeeded and takes off the refunds by the date they were made). Nothing is deleted; it can run again.
 */
export class RevenueIndexes1795478403790 implements MigrationInterface {
    name = "RevenueIndexes1795478403790";

    private static readonly INDEXES: Array<{ table: string; index: string; columns: string[] }> = [
        { table: "payments", index: "IDX_payments_succeeded", columns: ["succeeded_at"] },
        { table: "refunds", index: "IDX_refunds_status_created", columns: ["status", "created_date"] },
    ];

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        for (const { table, index, columns } of RevenueIndexes1795478403790.INDEXES) {
            await createIndexIfMissing(queryRunner, table, index, columns);
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const { table, index } of RevenueIndexes1795478403790.INDEXES) {
            if (await hasIndex(queryRunner, table, index)) {
                await queryRunner.query(`DROP INDEX ${quoteIdentifier(index)} ON ${quoteIdentifier(table)}`);
            }
        }
    }
}
