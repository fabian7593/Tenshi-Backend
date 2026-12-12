import { DataSource } from 'typeorm';

/**
 * Removes the rows of billing that hang from the subscriptions of the users of a test (periods,
 * changes, trials, redeemed coupons), before the test removes its subscriptions. [users] is a list of
 * ids, or a LIKE pattern ("<run>-%"). Only rows of those users are touched.
 */
export async function deleteBillingRecordsOf(ds: DataSource, users: string[] | string): Promise<void> {
    const byUser = typeof users === 'string' ? { sql: 'user_id LIKE ?', params: [users] } : { sql: 'user_id IN (?)', params: [users.length > 0 ? users : ['']] };
    const subscriptions = (await ds.query(`SELECT id FROM subscriptions WHERE ${byUser.sql}`, byUser.params)).map((row: any) => row.id);
    await ds.query(`DELETE FROM payment_credits WHERE payment_id IN (SELECT id FROM payments WHERE ${byUser.sql})`, byUser.params);
    if (subscriptions.length > 0) {
        await ds.query('DELETE FROM subscription_periods WHERE subscription_id IN (?)', [subscriptions]);
        await ds.query('DELETE FROM period_payments WHERE subscription_id IN (?)', [subscriptions]);
        await ds.query('DELETE FROM provider_subscription_endings WHERE subscription_id IN (?)', [subscriptions]);
        await ds.query('DELETE FROM subscription_changes WHERE subscription_id IN (?)', [subscriptions]);
        await ds.query('DELETE FROM subscription_free_charges WHERE subscription_id IN (?)', [subscriptions]);
    }
    await ds.query(`DELETE FROM billing_trials WHERE ${byUser.sql}`, byUser.params);
    await ds.query(`DELETE FROM coupon_redemptions WHERE ${byUser.sql}`, byUser.params);
    // 2.1x: the cards a checkout or a test saved for these users
    await ds.query(`DELETE FROM payment_methods WHERE ${byUser.sql}`, byUser.params);
}

/**
 * Says that the period in course of [subscriptionId] was paid with [amount] (minor units), for a subscription a test writes or moves by hand: what is
 * left of a period comes from what was paid for it (ADR 0033), and nobody paid for one that was only written in the table.
 */
export async function periodWasPaid(ds: DataSource, subscriptionId: number, amount: number): Promise<void> {
    await ds.query('INSERT INTO period_payments (subscription_id, amount, paid, period_start, period_end) SELECT id, ?, ?, current_period_start, current_period_end FROM subscriptions WHERE id = ?',
        [amount, amount, subscriptionId]);
}

/** What the sample plans of a fresh database carry and the billing tests read (tenshi/billing/PlanSeeder.ts). */
const SAMPLE_QUOTA: ReadonlyArray<{ plan: string; metric: string; limit: number }> = [
    { plan: 'free', metric: 'exports_per_month', limit: 5 },
    { plan: 'pro', metric: 'exports_per_month', limit: 100 },
];
const SAMPLE_FEATURES: ReadonlyArray<{ plan: string; feature: string }> = [{ plan: 'pro', feature: 'branding' }];

/**
 * Makes the plans free and pro of the test database carry the sample quota exports_per_month (5 and 100) and pro the feature
 * branding, as a fresh database seeds them (a database seeded by an older version may lack them). Returns the undo: it puts back
 * only what this call added or changed. Call getPlanCatalog().invalidate() after both.
 */
export async function useSamplePlanQuota(ds: DataSource): Promise<() => Promise<void>> {
    const undo: Array<() => Promise<unknown>> = [];
    const planId = async (code: string): Promise<number> => (await ds.query('SELECT id FROM plans WHERE code = ?', [code]))[0].id;
    for (const sample of SAMPLE_QUOTA) {
        const id = await planId(sample.plan);
        const [row] = await ds.query('SELECT id, limit_value FROM plan_limits WHERE plan_id = ? AND metric = ?', [id, sample.metric]);
        if (!row) {
            const inserted = await ds.query('INSERT INTO plan_limits (plan_id, metric, limit_value) VALUES (?, ?, ?)', [id, sample.metric, sample.limit]);
            undo.push(() => ds.query('DELETE FROM plan_limits WHERE id = ?', [inserted.insertId]));
        } else if (Number(row.limit_value) !== sample.limit) {
            await ds.query('UPDATE plan_limits SET limit_value = ? WHERE id = ?', [sample.limit, row.id]);
            undo.push(() => ds.query('UPDATE plan_limits SET limit_value = ? WHERE id = ?', [row.limit_value, row.id]));
        }
    }
    for (const sample of SAMPLE_FEATURES) {
        const id = await planId(sample.plan);
        const [row] = await ds.query('SELECT id, is_deleted FROM plan_features WHERE plan_id = ? AND feature = ?', [id, sample.feature]);
        if (!row) {
            const inserted = await ds.query('INSERT INTO plan_features (plan_id, feature) VALUES (?, ?)', [id, sample.feature]);
            undo.push(() => ds.query('DELETE FROM plan_features WHERE id = ?', [inserted.insertId]));
        } else if (Number(row.is_deleted) !== 0) {
            await ds.query('UPDATE plan_features SET is_deleted = 0 WHERE id = ?', [row.id]);
            undo.push(() => ds.query('UPDATE plan_features SET is_deleted = 1 WHERE id = ?', [row.id]));
        }
    }
    return async () => {
        for (const step of undo.reverse()) await step();
    };
}

/**
 * Removes the notices (user_notifications, written in the background by noticeUsers) of the users of a test whose email starts with
 * [run] + "-" (and the super admin created by the run since [startedAt]). The definitions stay: the start seeds them, as the sample plans.
 * Call it before the users are deleted: a notice points to its user.
 */
export async function deleteNoticesOf(ds: DataSource, run: string, startedAt: Date, superAdminEmail: string): Promise<void> {
    // The notices are written in the background: give the last ones a moment
    await new Promise(resolve => setTimeout(resolve, 300));
    await ds.query('DELETE FROM user_notifications WHERE user_receive IN (SELECT id FROM users WHERE email LIKE ? OR (email = ? AND created_date >= ?))',
        [`${run}-%`, superAdminEmail, startedAt]);}
