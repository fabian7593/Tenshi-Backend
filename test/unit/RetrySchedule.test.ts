import { canRetryByItself, graceEndsAt, nextRetryAt, retryDaysOf, trialEndsAt } from '@TenshiJS/billing/RetrySchedule';
import { paymentFailedNotice, trialEndingNotice } from '@TenshiJS/builtin/notification/subscribers/BillingNotices';

const DAY = 86_400_000;
const since = new Date('2026-06-01T10:00:00Z');
const late = (extra: object = {}): any => ({ status: 'past_due', past_due_since: since, renewal_attempts: 0, provider: 'fake', payment_method_ref: 'tok', provider_subscription_id: null, ...extra });

describe('RetrySchedule (B9 dates)', () => {
    const plans = { RETRY_DAYS: [1, 2, 5], GRACE_DAYS: 3 };
    it('only the retry days that fit inside the grace days count', () => {
        expect(retryDaysOf(plans)).toEqual([1, 2]);
        expect(retryDaysOf({ RETRY_DAYS: [], GRACE_DAYS: 3 })).toEqual([]);
    });
    it('the next retry is past_due_since + the day of the next attempt; none left or none possible gives null', () => {
        expect(nextRetryAt(late(), plans)).toEqual(new Date(since.getTime() + DAY));
        expect(nextRetryAt(late({ renewal_attempts: 1 }), plans)).toEqual(new Date(since.getTime() + 2 * DAY));
        expect(nextRetryAt(late({ renewal_attempts: 2 }), plans)).toBeNull();
        expect(nextRetryAt(late({ payment_method_ref: null }), plans)).toBeNull();
        expect(nextRetryAt(late({ provider_subscription_id: 'sub_1' }), plans)).toBeNull();
        expect(nextRetryAt(late({ status: 'active' }), plans)).toBeNull();
        expect(canRetryByItself(late())).toBe(true);
    });
    it('the grace end and the trial end', () => {
        expect(graceEndsAt(late(), plans)).toEqual(new Date(since.getTime() + 3 * DAY));
        expect(graceEndsAt(late({ status: 'active' }), plans)).toBeNull();
        const end = new Date('2026-06-10T00:00:00Z');
        expect(trialEndsAt({ status: 'trialing', current_period_end: end })).toEqual(end);
        expect(trialEndsAt({ status: 'active', current_period_end: end })).toBeNull();
    });
    it('the notices say the dates in each language, and when no retry is left', () => {
        const failed = paymentFailedNotice('pro', '2026-06-02T10:00:00Z', '2026-06-04T10:00:00Z', 'UTC', 7);
        expect(failed.texts.en.message).toMatch(/try again on June 2, 2026/);
        expect(failed.texts.es.message).toMatch(/2 de junio de 2026/);
        expect(paymentFailedNotice('pro', null, '2026-06-04T10:00:00Z', 'UTC', 7).texts.en.message).toMatch(/will not try again/);
        expect(trialEndingNotice('pro', '2026-06-10T00:00:00Z', 'UTC', 7).texts.es.subject).toMatch(/10 de junio de 2026/);
    });
});
