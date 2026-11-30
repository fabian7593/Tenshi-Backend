import { DataSource } from 'typeorm';

/**
 * Removes the rows of billing that hang from the subscriptions of the users of a test (periods,
 * changes, trials, redeemed coupons), before the test removes its subscriptions. [users] is a list of
 * ids, or a LIKE pattern ("<run>-%"). Only rows of those users are touched.
 */
export async function deleteBillingRecordsOf(ds: DataSource, users: string[] | string): Promise<void> {
    const byUser = typeof users === 'string' ? { sql: 'user_id LIKE ?', params: [users] } : { sql: 'user_id IN (?)', params: [users.length > 0 ? users : ['']] };
    const subscriptions = (await ds.query(`SELECT id FROM subscriptions WHERE ${byUser.sql}`, byUser.params)).map((row: any) => row.id);
    if (subscriptions.length > 0) {
        await ds.query('DELETE FROM subscription_periods WHERE subscription_id IN (?)', [subscriptions]);
        await ds.query('DELETE FROM subscription_changes WHERE subscription_id IN (?)', [subscriptions]);
    }
    await ds.query(`DELETE FROM billing_trials WHERE ${byUser.sql}`, byUser.params);
    await ds.query(`DELETE FROM coupon_redemptions WHERE ${byUser.sql}`, byUser.params);
}
