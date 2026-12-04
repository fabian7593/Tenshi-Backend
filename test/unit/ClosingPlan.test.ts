import { closingPlanOf } from '@TenshiJS/billing/ClosingPlan';

/* B7: when an organization that closes stops being used, by what it has paid */

const now = new Date('2026-12-04T12:00:00Z');
const later = new Date('2026-12-20T00:00:00Z');
const earlier = new Date('2026-12-01T00:00:00Z');
const price = (extra: object = {}) => ({ id: 1, planId: 1, type: 'recurring', amount: 1000, currency: 'USD', interval: 'month', intervalCount: 1,
                                          periodCount: null, trialDays: 0, providerPriceIds: {}, status: 'active', sortOrder: 0, ...extra }) as any;
const sub = (extra: object = {}) => ({ status: 'active', current_period_end: later, expires_at: null, cancel_at_period_end: false,
                                        provider_subscription_id: null, payment_method_ref: 'tok_1', ...extra }) as any;

describe('closingPlanOf', () => {
    it('closes at once without a period paid ahead', () => {
        expect(closingPlanOf(null, null, now)).toEqual(expect.objectContaining({ when: 'now', reason: 'free_plan', paidUntil: null }));
        expect(closingPlanOf(sub({ status: 'trialing' }), price(), now).reason).toBe('trial');
        expect(closingPlanOf(sub({ status: 'past_due' }), price(), now).reason).toBe('past_due');
        expect(closingPlanOf(sub(), price({ amount: 0 }), now).reason).toBe('free_plan');
        expect(closingPlanOf(sub(), price({ type: 'lifetime', interval: null }), now)).toEqual(expect.objectContaining({ when: 'now', reason: 'lifetime' }));
        expect(closingPlanOf(sub({ current_period_end: earlier }), price(), now)).toEqual(expect.objectContaining({ when: 'now', reason: 'period_over' }));
    });

    it('waits for the last paid day and stops the recurring charge of a recurring price', () => {
        const plan = closingPlanOf(sub(), price(), now);
        expect(plan).toEqual({ when: 'at_period_end', reason: 'paid_period', paidUntil: later, recurringChargeActive: true, stopRecurring: true });
        // Already set to end: nothing recurring is left to stop
        expect(closingPlanOf(sub({ cancel_at_period_end: true }), price(), now)).toEqual(expect.objectContaining({ recurringChargeActive: false, stopRecurring: false }));
        // Without a way to charge it, no charge is active (but it is still set to end)
        expect(closingPlanOf(sub({ payment_method_ref: null }), price(), now)).toEqual(expect.objectContaining({ recurringChargeActive: false, stopRecurring: true }));
    });

    it('a prepaid price is paid until its last period; an assigned plan until its period end', () => {
        const last = new Date('2027-03-01T00:00:00Z');
        expect(closingPlanOf(sub({ expires_at: last }), price({ type: 'prepaid', periodCount: 3 }), now))
            .toEqual({ when: 'at_period_end', reason: 'prepaid', paidUntil: last, recurringChargeActive: false, stopRecurring: false });
        expect(closingPlanOf(sub(), null, now)).toEqual(expect.objectContaining({ when: 'at_period_end', reason: 'assigned', paidUntil: later, stopRecurring: false }));
    });
});
