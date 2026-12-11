import { MigrationInterface, QueryRunner } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { BillingInterval, addInterval } from "tenshi/billing/Periods";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1v (module billing, ADR 0033): what the money rules need to remember.
 *   - period_payments: what was really paid for each period (and for the seats added in the middle of it). A change of plan gives back this, never
 *     the list price.
 *   - provider_subscription_endings: the subscriptions of Stripe and PayPal that Tenshi must see ended, until the provider confirms it.
 *   - subscription_changes.paid_up_to: the last row of period_payments its credit counted: what was paid after it is given back apart.
 * A database that already has customers loses nothing: the running subscriptions get the rows of the periods they already paid (the one in course,
 * the next ones paid early, every period of a prepaid plan); the balance an older version left on a subscription that ended goes to the current one
 * of its owner; and the ended ones that a provider could still renew are asked to end (the next run of the maintenance).
 * It reads in pages and writes row by row: no big table is locked. Nothing is deleted; it can run again.
 */
export class MoneyRules1795478404570 implements MigrationInterface {
    name = "MoneyRules1795478404570";
    /** Rows read at a time */
    private readonly page = 500;

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `period_payments` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`subscription_id` int UNSIGNED NOT NULL, " +
            "`period_payment_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`payment_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`amount` bigint UNSIGNED NOT NULL DEFAULT '0', " +
            "`paid` bigint UNSIGNED NOT NULL DEFAULT '0', " +
            "`period_start` datetime NOT NULL, " +
            "`period_end` datetime NOT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "INDEX `IDX_period_payments_subscription` (`subscription_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `provider_subscription_endings` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`provider` varchar(30) NOT NULL, " +
            "`provider_subscription_id` varchar(255) NOT NULL, " +
            "`subscription_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`ended_at` datetime NULL DEFAULT NULL, " +
            "`attempts` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`last_error` varchar(500) NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_provider_endings_subscription` (`provider`, `provider_subscription_id`), " +
            "INDEX `IDX_provider_endings_open` (`ended_at`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
        await addColumnIfMissing(queryRunner, "subscription_changes", "paid_up_to", "int UNSIGNED NULL");
        await this.paidPeriods(queryRunner);
        await this.ownerBalances(queryRunner);
        await this.pendingEndings(queryRunner);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "subscription_changes", "paid_up_to");
        await queryRunner.query("DROP TABLE IF EXISTS `provider_subscription_endings`");
        await queryRunner.query("DROP TABLE IF EXISTS `period_payments`");
    }

    /**
     * The periods each running subscription already paid, from what is known of it: its payments, its charges of 0 and the changes its credit covered.
     * The last one paid its last period, and so on backwards while a period is not over (one paid early, the next ones of a prepaid plan).
     */
    private async paidPeriods(queryRunner: QueryRunner): Promise<void> {
        const withPayments = await queryRunner.hasTable("payments");
        const prices = new Map<number, any>((await queryRunner.query(
            "SELECT id, type, amount, per_seat, `interval` AS unit, interval_count, period_count FROM plan_prices")).map((price: any) => [Number(price.id), price]));
        const now = new Date();
        for (let last = 0; ;) {
            // next_paid: the next period was paid early, at the price of the downgrade that waits for it
            const page: any[] = await queryRunner.query(
                "SELECT s.id, s.price_id, s.quantity, s.scheduled_price_id, s.scheduled_quantity, s.current_period_start, s.current_period_end, s.expires_at, " +
                "(s.scheduled_price_id IS NOT NULL AND EXISTS (SELECT 1 FROM subscription_changes c WHERE c.subscription_id = s.id AND c.status = 'scheduled' " +
                "AND c.effective_at <= s.current_period_start)) AS next_paid FROM subscriptions s JOIN plan_prices p ON p.id = s.price_id LEFT JOIN period_payments x ON x.subscription_id = s.id " +
                "WHERE s.id > ? AND s.current_owner IS NOT NULL AND s.complimentary = 0 AND s.status <> 'trialing' AND x.id IS NULL ORDER BY s.id LIMIT ?", [last, this.page]);
            if (page.length === 0) return;
            const ids = page.map(row => Number(row.id));
            const paid: any[] = withPayments ? await queryRunner.query(
                "SELECT p.subscription_id, p.id AS payment_id, p.price_id, p.quantity, p.succeeded_at AS at, p.discount_amount AS discount FROM payments p " +
                "LEFT JOIN subscription_changes c ON c.payment_id = p.id WHERE p.subscription_id IN (?) AND p.status IN ('succeeded', 'partially_refunded', 'refunded') " +
                "AND p.purpose IN ('subscription', 'renewal', 'change') AND c.added_seats_until IS NULL ORDER BY p.id DESC", [ids]) : [];
            const free: any[] = await queryRunner.query(
                "SELECT subscription_id, NULL AS payment_id, price_id, NULL AS quantity, created_date AS at, discount FROM subscription_free_charges WHERE subscription_id IN (?) ORDER BY id DESC", [ids]);
            const covered: any[] = await queryRunner.query(
                "SELECT subscription_id, NULL AS payment_id, to_price_id AS price_id, to_quantity AS quantity, effective_at AS at, 0 AS discount FROM subscription_changes " +
                "WHERE subscription_id IN (?) AND status = 'applied' AND charge = 0 AND credit > 0 AND added_seats_until IS NULL ORDER BY id DESC", [ids]);
            const running: any[] = await queryRunner.query(
                "SELECT subscription_id, price_id, quantity, period_start, period_end FROM subscription_periods WHERE subscription_id IN (?) AND period_start <= ? AND period_end > ?", [ids, now, now]);
            for (const row of page) {
                const of = (items: any[]) => items.filter(item => Number(item.subscription_id) === Number(row.id));
                // The last one first (at the same second a charge of 0 is after the payment that left the credit)
                const charges = [...of(free), ...of(covered), ...of(paid)].sort((a, b) => new Date(b.at ?? 0).getTime() - new Date(a.at ?? 0).getTime());
                const periods = this.periodsOf(row, charges, of(running), prices, now);
                // Nothing was paid for it: no row, so it has no credit to give back. All of them in one statement: never half of them
                if (periods.length > 0) {
                    await queryRunner.query("INSERT INTO period_payments (subscription_id, payment_id, amount, paid, period_start, period_end) VALUES ?", [periods]);
                }
            }
            last = ids[ids.length - 1];
        }
    }

    /** The rows of the periods [charges] (the last one first) paid for [subscription], the oldest first. [running]: its recorded period in course. */
    private periodsOf(subscription: any, charges: any[], running: any[], prices: Map<number, any>, now: Date): unknown[][] {
        const current = Number(subscription.next_paid) === 1 ? { price_id: subscription.scheduled_price_id, quantity: subscription.scheduled_quantity } : subscription;
        const prepaid = prices.get(Number(current.price_id))?.type === "prepaid" && subscription.expires_at !== null;
        const rows: unknown[][] = [];
        let end = new Date(prepaid ? subscription.expires_at : subscription.current_period_end);
        for (const charge of charges) {
            if (rows.length > 0 && end <= now) break;
            const recorded = prepaid || rows.length === 0 ? undefined : running.find(period => new Date(period.period_end).getTime() === end.getTime());
            const had = rows.length === 0 ? current : recorded ?? { price_id: charge.price_id ?? subscription.price_id, quantity: charge.quantity ?? subscription.quantity };
            const price = prices.get(Number(had.price_id)) ?? prices.get(Number(subscription.price_id));
            const length = Number(price.interval_count ?? 1) * (price.type === "prepaid" ? Number(price.period_count ?? 1) : 1);
            const start = recorded ? new Date(recorded.period_start) : rows.length === 0 && !prepaid ? new Date(subscription.current_period_start)
                : addInterval(end, (price.unit ?? "month") as BillingInterval, -length, ConfigManager.getInstance().getConfig().PLANS.TIMEZONE);
            const amount = Number(price.amount) * (Number(price.per_seat) === 1 ? Number(had.quantity ?? 1) : 1);
            rows.unshift([subscription.id, charge.payment_id, amount, Math.max(0, amount - Number(charge.discount ?? 0)), start, end]);
            end = start;
        }
        return rows;
    }

    /**
     * The credit is of the owner: what an older version left on a subscription that ended goes to the current one, in the same currency, so its next
     * renewal uses it. The rest stays where it is, and the next purchase in that currency takes it. One statement for each: never lost, never twice.
     */
    private async ownerBalances(queryRunner: QueryRunner): Promise<void> {
        const left: any[] = await queryRunner.query(
            "SELECT o.id, o.credit_balance AS amount, c.id AS current_id FROM subscriptions o JOIN plan_prices op ON op.id = o.price_id " +
            "JOIN subscriptions c ON c.current_owner = COALESCE(o.tenant_id, o.user_id) JOIN plan_prices cp ON cp.id = c.price_id AND cp.currency = op.currency " +
            "WHERE o.current_owner IS NULL AND o.credit_balance > 0 ORDER BY o.id");
        for (const { id, amount, current_id: current } of left) {
            await queryRunner.query("UPDATE subscriptions SET credit_balance = CASE WHEN id = ? THEN credit_balance + ? ELSE credit_balance - ? END WHERE id IN (?, ?)", [current, amount, amount, current, id]);
        }
    }

    /** The subscriptions that ended in Tenshi with their id at the provider still on the row: the provider is asked to end them (one it already ended confirms at once). */
    private async pendingEndings(queryRunner: QueryRunner): Promise<void> {
        const rows: any[] = await queryRunner.query(
            "SELECT s.provider, s.provider_subscription_id, MAX(s.id) AS id FROM subscriptions s WHERE s.current_owner IS NULL AND s.provider IS NOT NULL AND s.provider_subscription_id IS NOT NULL " +
            "AND NOT EXISTS (SELECT 1 FROM subscriptions c WHERE c.current_owner IS NOT NULL AND c.provider = s.provider AND c.provider_subscription_id = s.provider_subscription_id) " +
            "GROUP BY s.provider, s.provider_subscription_id");
        for (const row of rows) {
            await queryRunner.query("INSERT IGNORE INTO provider_subscription_endings (provider, provider_subscription_id, subscription_id) VALUES (?, ?, ?)", [row.provider, row.provider_subscription_id, row.id]);
        }
    }
}
