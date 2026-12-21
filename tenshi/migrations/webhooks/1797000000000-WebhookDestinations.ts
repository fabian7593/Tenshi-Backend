import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 4, the destinations of the webhooks (tenshi/entity/WebhookEndpoint.ts):
 *  - organization_id: the company a destination belongs to (multi-tenant), with its index;
 *  - off_reason, consecutive_failures, failing_since: a destination that keeps failing pauses by itself
 *    (WEBHOOKS.PAUSE_AFTER_FAILURES) and the screens say since when it fails.
 *
 * It can run again on a database that already has them.
 */
export class WebhookDestinations1797000000000 implements MigrationInterface {
    name = "WebhookDestinations1797000000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "webhook_endpoints", "organization_id", "varchar(100) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "webhook_endpoints", "off_reason", "varchar(20) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "webhook_endpoints", "consecutive_failures", "int UNSIGNED NOT NULL DEFAULT '0'");
        await addColumnIfMissing(queryRunner, "webhook_endpoints", "failing_since", "datetime NULL DEFAULT NULL");
        await createIndexIfMissing(queryRunner, "webhook_endpoints", "IDX_webhook_endpoints_organization", ["organization_id"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await hasIndex(queryRunner, "webhook_endpoints", "IDX_webhook_endpoints_organization")) {
            await queryRunner.query("DROP INDEX `IDX_webhook_endpoints_organization` ON `webhook_endpoints`");
        }
        for (const column of ["failing_since", "consecutive_failures", "off_reason", "organization_id"]) {
            await dropColumnIfExists(queryRunner, "webhook_endpoints", column);
        }
    }
}
