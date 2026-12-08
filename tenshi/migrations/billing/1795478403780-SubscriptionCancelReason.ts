import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex, quoteIdentifier } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1o (module billing): the business metrics of the platform (GET /subscriptions/metrics).
 *   - subscriptions.cancel_reason and subscriptions.cancel_comment: why a subscription was canceled (what the owner chose, or what the
 *     platform did: organization_closed, admin...). They are filled when it is canceled and cleared when it is resumed; the event and the
 *     audit keep the history. Both are null for the ones canceled before this migration.
 *   - subscriptions.replaces_subscription_id: the subscription a new one replaced when the owner bought another plan; the metrics count
 *     neither as a customer lost nor as a new customer.
 *   - Indexes for the aggregates by date: when a subscription started and ended (the indexes of payments and refunds are in the module payments).
 * Nothing is deleted; it can run again (it checks the columns and the indexes first).
 */
export class SubscriptionCancelReason1795478403780 implements MigrationInterface {
    name = "SubscriptionCancelReason1795478403780";

    private static readonly INDEXES: Array<{ table: string; index: string; columns: string[] }> = [
        { table: "subscriptions", index: "IDX_subscriptions_ended", columns: ["ended_at", "status"] },
        { table: "subscriptions", index: "IDX_subscriptions_created", columns: ["created_date"] },
        { table: "subscriptions", index: "IDX_subscriptions_replaces", columns: ["replaces_subscription_id"] },
    ];

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "subscriptions", "cancel_reason", "varchar(40) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "subscriptions", "cancel_comment", "varchar(500) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "subscriptions", "replaces_subscription_id", "int unsigned NULL DEFAULT NULL");
        for (const { table, index, columns } of SubscriptionCancelReason1795478403780.INDEXES) {
            await createIndexIfMissing(queryRunner, table, index, columns);
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const { table, index } of SubscriptionCancelReason1795478403780.INDEXES) {
            if (await hasIndex(queryRunner, table, index)) {
                await queryRunner.query(`DROP INDEX ${quoteIdentifier(index)} ON ${quoteIdentifier(table)}`);
            }
        }
        await dropColumnIfExists(queryRunner, "subscriptions", "replaces_subscription_id");
        await dropColumnIfExists(queryRunner, "subscriptions", "cancel_comment");
        await dropColumnIfExists(queryRunner, "subscriptions", "cancel_reason");
    }
}
