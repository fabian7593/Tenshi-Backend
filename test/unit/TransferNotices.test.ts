import ConfigManager from '@TenshiJS/config/ConfigManager';
import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';
import { noticePreviews } from '@TenshiJS/builtin/notification/utils/NoticePreviews';
import {
    TRANSFER_NOTICES, registerTransferNotices, rejectionReason, transferApprovedNotice, transferRejectedNotice, transferToReviewNotice, wasRejected,
} from '@TenshiJS/builtin/notification/subscribers/TransferNotices';

/*
    3.1.27: the notices of a bank transfer approved or rejected, without a database: what they say in each language, the reason the admin
    wrote, and which payments they are about.
*/

const URL = 'https://example.com/billing';
const payment = { paymentId: 5, reference: 'PAY-5', amount: 1250, currency: 'USD' };

describe('the notices of a transfer (3.1.27)', () => {
    it('approved: how much, the reference and that nothing else is needed; by email only when asked', () => {
        const notice = transferApprovedNotice(payment, URL, false);
        expect(notice).toEqual(expect.objectContaining({ code: 'TRANSFER_APPROVED', type: 'BILLING', email: false }));
        expect(notice.texts.en.subject).toBe('We received your transfer of $12.50');
        expect(notice.texts.es.message).toBe('Tu transferencia de USD 12,50 (referencia PAY-5) llegó y el pago está completo. No tienes que hacer nada más.'.replace('USD 12,50', notice.texts.es.variables!.amount));
        expect(notice.payload).toEqual({ payment_id: 5, reference: 'PAY-5', amount: 1250, currency: 'USD' });
        expect(notice.button?.url).toBe(URL);
        expect(transferApprovedNotice(payment, '', true)).toEqual(expect.objectContaining({ email: true }));
        expect(transferApprovedNotice(payment, '', true).button).toBeUndefined();
    });

    it('rejected: the reason the admin wrote, and what to do; without a reason it does not leave a hole', () => {
        const notice = transferRejectedNotice(payment, 'The amount is another one', URL);
        expect(notice.email).toBeUndefined();
        expect(notice.texts.en.message).toContain('could not confirm it, so the payment was not completed. Reason: The amount is another one. Check the transfer');
        expect(notice.texts.en.short).toBe('Reason: The amount is another one.');
        const silent = transferRejectedNotice(payment, null, URL);
        for (const language of SUPPORTED_LANGUAGES) {
            expect(silent.texts[language].message).not.toMatch(/[{}]|reason|motivo|理由|原因/i);
            expect(notice.texts[language].message).toContain('The amount is another one');
        }
    });

    it('the reason is taken out of the failure reason of the payment, without a double period and never too long', () => {
        expect(rejectionReason('rejected: The receipt is of another day.')).toBe('The receipt is of another day');
        expect(rejectionReason('rejected')).toBeNull();
        expect(rejectionReason('rejected: ')).toBeNull();
        expect(rejectionReason(null)).toBeNull();
        expect(Array.from(rejectionReason(`rejected: ${'a'.repeat(500)}`) ?? '')).toHaveLength(301);
    });

    it('the platform is told that a receipt waits: who sent it, how much, and the button that opens it', () => {
        const notice = transferToReviewNotice(payment, 'Panadería Luna', 'https://example.com/platform/payments/5');
        expect(notice.code).toBe(TRANSFER_NOTICES.TO_REVIEW);
        for (const language of SUPPORTED_LANGUAGES) {
            expect(notice.texts[language].message).toContain('Panadería Luna');
            expect(`${notice.texts[language].subject} ${notice.texts[language].message}`).not.toMatch(/[{}]/);
        }
        expect(notice.button?.url).toBe('https://example.com/platform/payments/5');
    });

    it('only a manual payment an admin rejected: a card declined or a transfer nobody sent is another thing', () => {
        expect(wasRejected({ flow: 'manual', reason: 'rejected: no' })).toBe(true);
        expect(wasRejected({ flow: 'manual', reason: 'rejected' })).toBe(true);
        expect(wasRejected({ flow: 'manual', reason: 'expired' })).toBe(false);
        expect(wasRejected({ flow: 'direct', reason: 'rejected: card' })).toBe(false);
    });

    it('listens to the payments in the background, and the owner of the SaaS can write its own words', () => {
        const names: string[] = [];
        registerTransferNotices({ on: ((_event: string, _handler: unknown, options: { mode: string; name: string }) => { names.push(`${options.name} ${options.mode}`); }) as any });
        expect(names).toEqual(['notification:transfer-approved async', 'notification:transfer-to-review async', 'notification:transfer-rejected async']);
        const codes = new Set(noticePreviews().map(preview => preview.notice.code));
        for (const code of Object.values(TRANSFER_NOTICES)) expect(codes.has(code)).toBe(true);
        expect(ConfigManager.getInstance().getConfig().PAYMENTS.RECEIPTS).toBeDefined();
    });
});
