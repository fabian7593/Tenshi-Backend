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
        await ds.query('DELETE FROM subscription_free_charges WHERE subscription_id IN (?)', [subscriptions]);
    }
    await ds.query(`DELETE FROM billing_trials WHERE ${byUser.sql}`, byUser.params);
    await ds.query(`DELETE FROM coupon_redemptions WHERE ${byUser.sql}`, byUser.params);
}

/** The notice codes the framework creates on first use (SystemNotice): the definitions a test run creates are removed with it. */
const SYSTEM_NOTICE_CODES = ['ORGANIZATION_CLOSING_SCHEDULED', 'ORGANIZATION_CLOSING_CANCELED', 'ORGANIZATION_CLOSED', 'SUBSCRIPTION_TRIAL_ENDING', 'SUBSCRIPTION_PAYMENT_FAILED', 'SUBSCRIPTION_RENEWAL_DUE'];

/**
 * Removes the notices (user_notifications, written in the background by noticeUsers) of the users of a test whose email starts with
 * [run] + "-" (and the super admin created by the run), and the definitions of the system notices created since [startedAt].
 * Call it before the users are deleted: a notice points to its user.
 */
export async function deleteNoticesOf(ds: DataSource, run: string, startedAt: Date, superAdminEmail: string): Promise<void> {
    // The notices are written in the background: give the last ones a moment
    await new Promise(resolve => setTimeout(resolve, 300));
    await ds.query('DELETE FROM user_notifications WHERE user_receive IN (SELECT id FROM users WHERE email LIKE ? OR (email = ? AND created_date >= ?))',
        [`${run}-%`, superAdminEmail, startedAt]);
    await ds.query('DELETE FROM notifications WHERE is_system = 1 AND code IN (?) AND created_date >= ?', [SYSTEM_NOTICE_CODES, startedAt]);
}
