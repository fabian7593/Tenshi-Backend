import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1x (module payments): the saved payment methods of each payer (table payment_methods), with at most one "principal" and one
 * "backup" per owner (unique index owner_id + role). The method each current subscription charges today (subscriptions.payment_method_ref)
 * is registered as the principal of its owner, with the brand and last 4 digits of its last succeeded payment when it has them.
 * Nothing is deleted; it can run again (IF NOT EXISTS, and a method that is already there is not added twice).
 */
export class PaymentMethods1795478404580 implements MigrationInterface {
    name = "PaymentMethods1795478404580";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `payment_methods` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`owner_id` varchar(100) NOT NULL, " +
            "`organization_id` varchar(36) NULL DEFAULT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`provider` varchar(30) NOT NULL, " +
            "`provider_ref` varchar(255) NULL DEFAULT NULL, " +
            "`provider_customer_ref` varchar(255) NULL DEFAULT NULL, " +
            "`setup_ref` varchar(255) NULL DEFAULT NULL, " +
            "`next_action` text NULL DEFAULT NULL, " +
            "`status` varchar(10) NOT NULL DEFAULT 'pending', " +
            "`type` varchar(10) NULL DEFAULT NULL, " +
            "`brand` varchar(30) NULL DEFAULT NULL, " +
            "`last4` varchar(4) NULL DEFAULT NULL, " +
            "`exp_month` tinyint UNSIGNED NULL DEFAULT NULL, " +
            "`exp_year` smallint UNSIGNED NULL DEFAULT NULL, " +
            "`wallet` varchar(20) NULL DEFAULT NULL, " +
            "`role` varchar(10) NULL DEFAULT NULL, " +
            "`idempotency_key` varchar(150) NULL DEFAULT NULL, " +
            "`request_hash` char(64) NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "`removed_at` datetime NULL DEFAULT NULL, " +
            "UNIQUE INDEX `IDX_payment_methods_owner_role` (`owner_id`, `role`), " +
            "UNIQUE INDEX `IDX_payment_methods_idempotency` (`idempotency_key`), " +
            "INDEX `IDX_payment_methods_ref` (`provider`, `provider_ref`), " +
            "INDEX `IDX_payment_methods_user` (`user_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        const subscriptions: Array<{ id: number; owner: string; tenant_id: string | null; user_id: string; provider: string; ref: string }> = await queryRunner.query(
            "SELECT `id`, `current_owner` AS `owner`, `tenant_id`, `user_id`, `provider`, `payment_method_ref` AS `ref` FROM `subscriptions` " +
            "WHERE `current_owner` IS NOT NULL AND `provider` IS NOT NULL AND `payment_method_ref` IS NOT NULL");
        for (const subscription of subscriptions) {
            const known = await queryRunner.query(
                "SELECT `id` FROM `payment_methods` WHERE `owner_id` = ? AND `provider` = ? AND `provider_ref` = ? AND `removed_at` IS NULL LIMIT 1",
                [subscription.owner, subscription.provider, subscription.ref]);
            if (known.length > 0) continue;
            const principal = await queryRunner.query("SELECT `id` FROM `payment_methods` WHERE `owner_id` = ? AND `role` = 'principal' LIMIT 1", [subscription.owner]);
            const card = await this.lastCardOf(queryRunner, subscription.id);
            await queryRunner.query(
                "INSERT INTO `payment_methods` (`owner_id`, `organization_id`, `user_id`, `provider`, `provider_ref`, `status`, `type`, `brand`, `last4`, `role`) " +
                "VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)",
                [subscription.owner, subscription.tenant_id, subscription.user_id, subscription.provider, subscription.ref,
                 card.type, card.brand, card.last4, principal.length > 0 ? null : "principal"]);
        }
    }

    /** The brand and last 4 digits the last succeeded payment of the subscription kept in its metadata (payment_method), when it has them. */
    private async lastCardOf(queryRunner: QueryRunner, subscriptionId: number): Promise<{ type: string; brand: string | null; last4: string | null }> {
        const rows: Array<{ metadata: string | null }> = await queryRunner.query(
            "SELECT `metadata` FROM `payments` WHERE `subscription_id` = ? AND `status` = 'succeeded' AND `metadata` IS NOT NULL ORDER BY `id` DESC LIMIT 5",
            [subscriptionId]);
        for (const row of rows) {
            try {
                const method = JSON.parse(String(row.metadata))?.payment_method;
                if (method && typeof method === "object") {
                    const last4 = typeof method.last4 === "string" && /^\d{4}$/.test(method.last4) ? method.last4 : null;
                    const brand = typeof method.brand === "string" && method.brand !== "" ? method.brand.slice(0, 30) : null;
                    return { type: method.type === "wallet" ? "wallet" : "card", brand, last4 };
                }
            } catch {
                // A metadata that cannot be read says nothing about the card
            }
        }
        return { type: "card", brand: null, last4: null };
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `payment_methods`");
    }
}
