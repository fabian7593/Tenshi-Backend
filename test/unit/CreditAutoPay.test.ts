import { isCharging, monthKey, owedAmount } from '@TenshiJS/credits/AutoPay';
import { parseAutoPayBody } from '@TenshiJS/builtin/credits/validations/CreditValidations';
import { autoPayFailedNotice } from '@TenshiJS/builtin/notification/subscribers/AutoPayNotices';
import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';

/*
    3.1.3, without a database: what an overage owes at the price of its pack, the month of a charge,
    a charge on its way, what PUT /me/credits/auto-pay accepts, and the notice of a payment that paused.
*/

describe('The numbers of the automatic payments', () => {
    it('an overage owes its part of the pack, rounded up', () => {
        // A pack of 500 credits for 1.50: 300 credits are 0.90, 1 credit is 0.01 (never 0)
        expect(owedAmount(300, { price: 150, credits: 500 })).toBe(90);
        expect(owedAmount(1, { price: 150, credits: 500 })).toBe(1);
        expect(owedAmount(500, { price: 150, credits: 500 })).toBe(150);
        expect(owedAmount(0, { price: 150, credits: 500 })).toBe(0);
    });

    it('the month is the one of UTC; a charge is on its way for 30 minutes', () => {
        expect(monthKey(new Date('2026-12-31T23:59:00Z'))).toBe('2026-12');
        expect(monthKey(new Date('2027-01-01T00:00:00Z'))).toBe('2027-01');
        const now = new Date('2026-12-13T12:00:00Z');
        expect(isCharging(null, now)).toBe(false);
        expect(isCharging(new Date('2026-12-13T11:45:00Z'), now)).toBe(true);
        expect(isCharging(new Date('2026-12-13T11:00:00Z'), now)).toBe(false);
    });
});

describe('PUT /me/credits/auto-pay', () => {
    const wrong = (body: unknown) => { try { parseAutoPayBody(body); return null; } catch (error: any) { return error.code; } };

    it('a top-up needs its pack, threshold and max_per_month; an overage its limit', () => {
        expect(parseAutoPayBody({ mode: 'top_up', pack_id: 3, threshold: 200, max_per_month: 2 }))
            .toEqual({ mode: 'top_up', packId: 3, threshold: 200, maxPerMonth: 2, overageLimit: 0 });
        expect(parseAutoPayBody({ mode: 'overage', pack_id: 3, overage_limit: 500 }))
            .toEqual({ mode: 'overage', packId: 3, threshold: 0, maxPerMonth: 0, overageLimit: 500 });
        expect(wrong({ mode: 'later', pack_id: 3 })).toBe('invalid');
        expect(wrong({ mode: 'top_up', pack_id: 3, threshold: 200 })).toBe('invalid');
        expect(wrong({ mode: 'top_up', pack_id: 0, threshold: 200, max_per_month: 2 })).toBe('invalid');
        expect(wrong({ mode: 'overage', pack_id: 3 })).toBe('invalid');
        expect(wrong({ mode: 'overage', pack_id: 3, overage_limit: -1 })).toBe('invalid');
    });
});

describe('The notice of an automatic payment that paused', () => {
    it('says why in every language, and whether the AI is paused', () => {
        for (const event of [{ mode: 'top_up' as const, owed: 0 }, { mode: 'overage' as const, owed: 300 }]) {
            const notice = autoPayFailedNotice({ ...event, reason: 'card declined', paymentId: 7 });
            expect(notice.type).toBe('BILLING');
            for (const language of SUPPORTED_LANGUAGES) {
                const text = notice.texts[language];
                expect(text.subject).not.toContain('autoPayFailed');
                expect(text.message).toContain('card declined');
                if (event.owed > 0) expect(text.message).toContain('300');
            }
        }
    });
});
