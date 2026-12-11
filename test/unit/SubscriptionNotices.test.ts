import {
    SUBSCRIPTION_NOTICES, activatedNotice, canceledNotice, changeAppliedNotice, changeScheduledNotice, endedNotice, refundedNotice, resumedNotice, seatsChangedNotice,
} from '@TenshiJS/builtin/notification/subscribers/SubscriptionNotices';
import { noticePreviews } from '@TenshiJS/builtin/notification/utils/NoticePreviews';
import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';

/*
    2.1p.2 (A13): the texts of the notices of the life of a plan, in English and Spanish (no database): the next payment of a plan
    that became active, a complimentary plan that never talks about payments, an upgrade and a scheduled downgrade, a cancel with how to
    undo it, the end with the default plan, and a refund with its receipt (else the reference). The preview has every one of them.
*/

const URL = 'https://example.com/billing';
const textsOf = (notice: { texts: { en: { subject: string; message: string }; es: { subject: string; message: string } } }) =>
    `${notice.texts.en.subject} ${notice.texts.en.message} ${notice.texts.es.subject} ${notice.texts.es.message}`;

describe('the notices of the life of a plan (2.1p.2)', () => {
    it('active: the next payment in both languages, with the billing button', () => {
        const notice = activatedNotice('Pro', 7, 'UTC', URL, { next: { at: '2026-02-15T00:00:00.000Z', total: 1900, currency: 'USD' } });
        expect(notice).toEqual(expect.objectContaining({ code: SUBSCRIPTION_NOTICES.ACTIVATED, type: 'BILLING', payload: { subscription_id: 7, next_payment_at: '2026-02-15T00:00:00.000Z' } }));
        expect(notice.texts.en.message).toContain('Your next payment, $19.00, is on February 15, 2026.');
        expect(notice.texts.es.subject).toBe('Tu plan Pro está activo');
        expect(notice.texts.es.message).toContain('Tu próximo pago, USD 19.00, es el 15 de febrero de 2026.');
        expect(notice.texts['pt-BR'].message).toContain('US$ 19,00');
        expect(notice.texts['pt-BR'].message).toContain('15 de fevereiro de 2026');
        expect(notice.texts['zh-CN'].message).toContain('2026年2月15日');
        expect(notice.texts.ja.message).toContain('2026年2月15日');
        expect(notice.button).toEqual({ label: expect.objectContaining({ en: 'Open billing', es: 'Abrir facturación' }), url: URL });
        // Without a next payment (a prepaid or free price) nor a billing page: no sentence and no button
        const plain = activatedNotice('Pro', 7, 'UTC', '');
        expect(plain.texts.en.message).not.toMatch(/next payment/);
        expect(plain.button).toBeUndefined();
    });

    it('a complimentary plan never talks about payments, with or without an end', () => {
        const dated = activatedNotice('Pro', 7, 'UTC', URL, { complimentary: true, endsAt: '2026-06-30T00:00:00.000Z', defaultPlan: 'Free' });
        expect(dated.texts.en.message).toBe('You have the Pro plan for free, a gift of the platform. It lasts until June 30, 2026. Then your account moves to the Free plan.');
        expect(dated.texts.es.message).toContain('Dura hasta el 30 de junio de 2026. Después tu cuenta pasa al plan Free.');
        expect(dated.payload).toEqual({ subscription_id: 7, complimentary: true, ends_at: '2026-06-30T00:00:00.000Z' });
        const forever = activatedNotice('Pro', 7, 'UTC', URL, { complimentary: true, endsAt: null });
        expect(forever.texts.en.message).toContain('It has no end date.');
        expect(forever.texts.es.message).toContain('No tiene fecha de fin.');
        const canceled = canceledNotice('Pro', '2026-02-15T00:00:00.000Z', 'UTC', 7, URL, { complimentary: true, defaultPlan: 'Free' });
        for (const notice of [dated, forever, canceled]) expect(textsOf(notice)).not.toMatch(/pay|charg|pago|cobr/i);
    });

    it('changes: applied from today (with or without the old plan) and scheduled with its date and how to undo it', () => {
        expect(changeAppliedNotice('Starter', 'Pro', 7, URL).texts.en.message).toBe('Your plan changed from Starter to Pro. It applies from today, with everything Pro includes.');
        expect(changeAppliedNotice('', 'Pro', 7, URL).texts.es.message).toBe('Tu plan cambió a Pro. Aplica desde hoy, con todo lo que incluye Pro.');
        const scheduled = changeScheduledNotice('Pro', 'Starter', '2026-02-15T00:00:00.000Z', 'UTC', 7, URL);
        expect(scheduled.texts.en.subject).toBe('Your plan changes to Starter on February 15, 2026');
        expect(scheduled.texts.es.subject).toBe('Tu plan cambia a Starter el 15 de febrero de 2026');
        expect(scheduled.texts.en.message).toContain('undo the change on your billing page');
        expect(scheduled.payload).toEqual(expect.objectContaining({ status: 'scheduled', from_plan: 'Pro', to_plan: 'Starter' }));
    });

    it('2.1r: another number of seats says how many there were and how many there are, from today or with its date and how to undo it', () => {
        const more = seatsChangedNotice({ planName: 'Team', from: 3, to: 5 }, null, 'UTC', 7, URL);
        expect(more.code).toBe(SUBSCRIPTION_NOTICES.CHANGED);
        expect(more.texts.en).toEqual(expect.objectContaining({ subject: 'Seats on your Team plan: now 5', message: 'The seats on your Team plan went from 3 to 5. It applies from today.' }));
        expect(more.texts.es).toEqual(expect.objectContaining({ subject: 'Asientos de tu plan Team: ahora 5', message: 'Los asientos de tu plan Team pasaron de 3 a 5. Aplica desde hoy.' }));
        expect(more.payload).toEqual({ subscription_id: 7, status: 'applied', from_plan: 'Team', to_plan: 'Team', from_quantity: 3, to_quantity: 5 });

        const fewer = seatsChangedNotice({ planName: 'Team', from: 1200, to: 4 }, '2026-02-15T00:00:00.000Z', 'UTC', 7, URL);
        expect(fewer.texts.en.subject).toBe('Seats on your Team plan: 4 from February 15, 2026');
        expect(fewer.texts.en.message).toContain('You keep 1,200 seats until February 15, 2026; then your Team plan has 4.');
        expect(fewer.texts.es.message).toContain('Puedes deshacer el cambio');
        for (const language of SUPPORTED_LANGUAGES) expect(fewer.texts[language].message).not.toMatch(/[{}]/);
        expect(fewer.payload).toEqual(expect.objectContaining({ status: 'scheduled', effective_at: '2026-02-15T00:00:00.000Z' }));
    });

    it('cancel, resume and end', () => {
        const canceled = canceledNotice('Pro', '2026-02-15T00:00:00.000Z', 'UTC', 7, URL, { defaultPlan: 'Free' });
        expect(canceled.texts.en.message).toBe('You canceled the Pro plan. It stays active until February 15, 2026; then your account moves to the Free plan. ' +
            'Nothing more will be charged. Changed your mind? Resume it on your billing page before February 15, 2026 and nothing changes.');
        expect(canceled.texts.es.subject).toBe('Cancelaste Pro: sigue activo hasta el 15 de febrero de 2026');
        expect(canceled.button?.label).toEqual(expect.objectContaining({ en: 'Resume the plan', es: 'Reactivar el plan' }));
        // The platform can undo it too: it does not say who did
        expect(resumedNotice('Pro', '2026-02-15T00:00:00.000Z', 'UTC', 7, URL).texts.es.message).toBe('El plan Pro se reactivó: ya no termina el 15 de febrero de 2026 y sigue como antes.');
        // Nobody charges the next period by itself (its provider cannot renew it any more): it says how to pay it
        const byHand = resumedNotice('Pro', '2026-02-15T00:00:00.000Z', 'UTC', 7, URL, true);
        expect(byHand.texts.en.message).toBe('The Pro plan was resumed: it no longer ends on February 15, 2026 and goes on as before. ' +
            'The next period is not charged automatically: pay it on your billing page before February 15, 2026, or save a card there.');
        for (const language of ['es', 'ja', 'pt-BR', 'zh-CN'] as const) {
            expect(byHand.texts[language].message.length).toBeGreaterThan(resumedNotice('Pro', '2026-02-15T00:00:00.000Z', 'UTC', 7, URL).texts[language].message.length + 10);
        }
        expect(endedNotice('Pro', 'Free', 7, URL).texts.en.message).toBe('Your Pro plan ended. Your account is now on the Free plan. Nothing was deleted: choose a plan on your billing page whenever you want.');
        expect(endedNotice('Pro', null, 7, URL).texts.es.message).toBe('Tu plan Pro terminó. No se borró nada: elige un plan en tu página de facturación cuando quieras.');
    });

    it('a refund: the amount and its payment (the receipt number, else the reference)', () => {
        const payment = { paymentId: 3, paidAt: '2026-01-15T12:00:00.000Z', total: 1900, currency: 'USD', receipt: 'R-2026-000123', reference: 'pay_1' };
        const partial = refundedNotice(700, false, payment, 'UTC');
        expect(partial.texts.en.subject).toBe('We refunded $7.00');
        expect(partial.texts.en.message).toContain('We refunded $7.00 of your payment of $19.00 made on January 15, 2026 (receipt R-2026-000123).');
        expect(partial.texts.es.message).toContain('Te devolvimos USD 7.00 de tu pago de USD 19.00 del 15 de enero de 2026 (recibo R-2026-000123).');
        expect(refundedNotice(1900, true, { ...payment, receipt: null }, 'UTC').texts.en.message).toContain('We refunded $19.00, all of your payment of $19.00 made on January 15, 2026 (reference pay_1).');
        expect(partial.payload).toEqual({ payment_id: 3, refunded_amount: 700, currency: 'USD', full: false, receipt: 'R-2026-000123' });
    });

    it('the preview has every new notice, each with its texts in the five languages', () => {
        const previews = noticePreviews();
        const codes = new Set(previews.map(preview => preview.notice.code));
        for (const code of Object.values(SUBSCRIPTION_NOTICES)) expect(codes.has(code)).toBe(true);
        expect(new Set(previews.map(preview => preview.id)).size).toBe(previews.length);
        for (const { notice } of previews) {
            for (const language of SUPPORTED_LANGUAGES) {
                expect(notice.texts[language].subject.length).toBeGreaterThan(0);
                expect(notice.texts[language].subject.length).toBeLessThanOrEqual(100);
                expect(notice.texts[language].message.length).toBeLessThanOrEqual(800);
            }
        }
    });
});
