import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';
import { refusalOf, resetProviderRefusals, tellProviderRefusal } from '@TenshiJS/ai/http/ProviderRefusal';
import { eventBus } from '@TenshiJS/events/EventBus';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { companyNoticeLink, inAppUrl } from '@TenshiJS/services/EmailServices/EmailLinks';
import { noticePreviews } from '@TenshiJS/builtin/notification/utils/NoticePreviews';
import { BILLING_NOTICES, planEndsSoonNotice, planRenewsSoonNotice } from '@TenshiJS/builtin/notification/subscribers/BillingNotices';
import { PAYMENT_ATTENTION_NOTICES, paymentAttentionNotice, registerPaymentAttentionNotices } from '@TenshiJS/builtin/notification/subscribers/PaymentAttentionNotices';
import { AI_PROVIDER_NOTICES, providerRefusedNotice, registerAiProviderNotices } from '@TenshiJS/builtin/notification/subscribers/AiProviderNotices';
import {
    ORGANIZATION_ACCESS_NOTICES, accessChangeOf, accessNotice, ownerBeforeNotice, ownerNowNotice, registerOrganizationAccessNotices,
} from '@TenshiJS/builtin/notification/subscribers/OrganizationAccessNotices';
import { CREDIT_NOTICES, creditsExhaustedNotice, creditsExpiringNotice, registerCreditNotices } from '@TenshiJS/builtin/notification/subscribers/CreditNotices';

/*
    3.1.27: the notices that were missing, without a database: what each one says, with which button, and which answers of a provider of AI
    refuse the platform and not the call. Who gets them is in test/e2e/ImportantNotices.e2e.test.ts and ImportantNoticesMulti.e2e.test.ts.
*/

const URL = 'https://example.com/page';
const everyText = (notice: { texts: Record<string, { subject: string; message: string; short?: string }> }) =>
    SUPPORTED_LANGUAGES.flatMap(language => [notice.texts[language].subject, notice.texts[language].message, notice.texts[language].short ?? '']);

describe('the notices that were missing (3.1.27)', () => {
    it('a plan paid in advance says when it ends and that it must be paid again', () => {
        const notice = planEndsSoonNotice('Pro', '2026-02-15T12:00:00.000Z', 'UTC', 7, URL);
        expect(notice.code).toBe(BILLING_NOTICES.ENDS_SOON);
        expect(notice.texts.en.message).toBe('Your Pro plan ends on February 15, 2026 and does not renew by itself: you paid it in advance. To keep it without interruption, pay it again before that day.');
        expect(notice.texts.es.subject).toBe('Tu plan Pro termina el 15 de febrero de 2026');
        expect(notice.button?.url).toBe(URL);
        expect(planEndsSoonNotice('Pro', '2026-02-15T12:00:00.000Z', 'UTC', 7, '').button).toBeUndefined();
    });

    it('a long plan that renews by itself says the day, the amount, the card and how to avoid it', () => {
        const notice = planRenewsSoonNotice('Pro', '2026-02-15T12:00:00.000Z', 19000, 'USD', { last4: '4242' }, 'UTC', 7, URL);
        expect(notice.texts.en.message).toContain('renews by itself on February 15, 2026. That day we will charge $190.00 to');
        expect(notice.texts.en.message).toContain('4242');
        expect(notice.texts.en.message).toContain('cancel before that day');
        expect(notice.texts.es.message).toMatch(/Ese día cobraremos USD\s190\.00 a la tarjeta terminada en 4242\./);
        expect(notice.texts['pt-BR'].message).not.toMatch(/ (no|na|em) (no|na|em) /);
        expect(planRenewsSoonNotice('Pro', '2026-02-15T12:00:00.000Z', 19000, 'USD', null, 'UTC', 7, URL).texts.en.message).not.toContain('4242');
        expect(notice.payload).toEqual({ subscription_id: 7, renews_at: '2026-02-15T12:00:00.000Z', amount: 19000, currency: 'USD' });
    });

    it('a payment a person must look at: another text per reason, and no button without a payment of ours', () => {
        const reasons = ['wrong_amount', 'paid_less', 'kept_as_credit', 'no_credit', 'refund_spent', 'refund_failed'] as const;
        const messages = reasons.map(reason => paymentAttentionNotice({ paymentId: 3, reference: 'PAY-3', provider: 'stripe', reason }, URL).texts.en.message);
        expect(new Set(messages).size).toBe(reasons.length);
        for (const message of messages) expect(message).toContain('PAY-3');
        expect(paymentAttentionNotice({ paymentId: 0, reference: 'sub_1', provider: 'stripe', reason: 'refund_spent' }, '').button).toBeUndefined();
    });

    it('the provider of AI refused the platform: which one, why and what to do, never the key', () => {
        const key = providerRefusedNotice('anthropic', 'key', 401);
        expect(key.texts.en.subject).toBe('The AI of anthropic is not answering');
        expect(key.texts.es.message).toContain('rechazó la clave de tu plataforma (error 401)');
        expect(providerRefusedNotice('openai', 'balance', 429).texts.en.message).toContain('has no money left (error 429)');
    });

    it('a company handed over says it to both people, and each change of access has its own words', () => {
        expect(ownerNowNotice('Luna', 'Ana Rojas', 'o1', URL).texts.en.message).toBe('Ana Rojas handed Luna over to you. From now on you decide about its people, its plan and its payments.');
        const before = ownerBeforeNotice('Luna', 'Ana Rojas', 'o1', URL);
        expect(before.type).toBe('SECURITY');
        expect(before.texts.en.message).toContain('If it was not you, change your password');
        const subjects = (['ADDED', 'PAUSED', 'BACK', 'REMOVED'] as const).map(change => accessNotice(change, 'Luna', 'o1', URL).texts.es.subject);
        expect(subjects).toEqual(['Ya tienes acceso a Luna', 'Tu acceso a Luna está en pausa', 'Vuelves a tener acceso a Luna', 'Ya no tienes acceso a Luna']);
    });

    it('the new owner reads what happened to the saved card and until when the plan is paid; the button goes to pay it', () => {
        const BILLING = 'https://app.test/billing';
        const payBefore = '2026-02-15T03:00:00.000Z';
        const to = (payment: { cardsRemoved: number; payBefore: string | null; cardRenews: boolean; autoPayStopped: boolean }) => ownerNowNotice('Luna', 'Ana Rojas', 'o1', URL, payment, BILLING, 'America/Costa_Rica');
        const all = to({ cardsRemoved: 2, payBefore, cardRenews: true, autoPayStopped: true });
        // The day of the company, not the one of the server
        expect(all.texts.es.message).toBe('Ana Rojas te entregó Luna. Desde ahora tú decides sobre sus personas, su plan y sus pagos. ' +
            'La tarjeta que Ana Rojas tenía guardada se quitó y no se volverá a cobrar. El plan sigue hasta el 14 de febrero de 2026: agrega tu tarjeta para que se renueve, o paga antes de ese día. ' +
            'La compra automática de créditos de IA quedó apagada; vuelve a encenderla si la quieres.');
        // The bell says it too: it shows one short text, not the whole message
        expect(all.texts.es.short).toMatch(/^La tarjeta que Ana Rojas tenía guardada se quitó.*El plan sigue hasta el 14 de febrero/);
        expect(ownerNowNotice('Luna', 'Ana Rojas', 'o1', URL).texts.es.short).toBeUndefined();
        expect(all.payload).toEqual(expect.objectContaining({ pay_before: payBefore }));
        expect(all.button?.url).toBe(BILLING);
        for (const texts of Object.values(all.texts)) expect(texts.message).not.toMatch(/[{}]|  /);
        // Where a saved card does not renew the plan (Stripe, PayPal), it is not offered as if it did
        const byHand = to({ cardsRemoved: 1, payBefore, cardRenews: false, autoPayStopped: false }).texts.es.message;
        expect(byHand).toContain('El plan sigue hasta el 14 de febrero de 2026: paga antes de ese día para conservarlo.');
        expect(byHand).not.toContain('agrega tu tarjeta');
        // Theirs pays from now on: nothing to do, so the button is the one of always
        const nothingToPay = to({ cardsRemoved: 1, payBefore: null, cardRenews: false, autoPayStopped: false });
        expect(nothingToPay.texts.en.message).toMatch(/had saved here was taken out and will not be charged\.$/);
        expect(nothingToPay.button?.url).toBe(URL);
        // No card was there: the plain notice
        expect(to({ cardsRemoved: 0, payBefore: null, cardRenews: false, autoPayStopped: false }).texts).toEqual(ownerNowNotice('Luna', 'Ana Rojas', 'o1', URL).texts);
    });

    it('the owner before reads that their card is out, only when they had one', () => {
        expect(ownerBeforeNotice('Luna', 'Ana Rojas', 'o1', URL, true).texts.es.message).toContain('La tarjeta que tenías guardada ahí se quitó y no se te volverá a cobrar.');
        expect(ownerBeforeNotice('Luna', 'Ana Rojas', 'o1', URL).texts.es.message).not.toContain('tarjeta');
        for (const texts of Object.values(ownerBeforeNotice('Luna', 'Ana Rojas', 'o1', URL, true).texts)) expect(texts.message).toContain(texts.short);
    });

    it('only a change of the state of a member is told: another role is not', () => {
        expect(accessChangeOf({ status: { from: 'active', to: 'suspended' } })).toBe('PAUSED');
        expect(accessChangeOf({ status: { from: 'suspended', to: 'active' } })).toBe('BACK');
        expect(accessChangeOf({ role: { from: 'member', to: 'admin' } })).toBeNull();
    });

    it('credits that ran out say how many there are, how many were needed and why nothing is bought by itself', () => {
        const none = creditsExhaustedNotice('Luna', { available: 1200, needed: 5000, autoPay: 'none', autoPayLimit: null }, URL).texts.en.message;
        expect(none).toContain('there are 1,200 left and the last request needed 5,000');
        expect(none).toContain('You can buy a pack now');
        expect(creditsExhaustedNotice('Luna', { available: 0, needed: 5, autoPay: 'top_up_full', autoPayLimit: 3 }, URL).texts.en.message).toContain('the most you allow in a month (3)');
        expect(creditsExhaustedNotice('Luna', { available: 0, needed: 5, autoPay: 'overage_full', autoPayLimit: 900 }, URL).texts.es.message).toContain('al límite que elegiste (900 créditos)');
        const expiring = creditsExpiringNotice(1200, '2026-02-15T12:00:00.000Z', 'UTC', URL);
        expect(expiring.texts.en.subject).toBe('1,200 AI credits expire on February 15, 2026');
    });

    it('no text has a variable without its value, in any language', () => {
        const notices = [
            planEndsSoonNotice('Pro', '2026-02-15T12:00:00.000Z', 'UTC', 7, URL), planRenewsSoonNotice('Pro', '2026-02-15T12:00:00.000Z', 100, 'USD', null, 'UTC', 7, URL),
            paymentAttentionNotice({ paymentId: 3, reference: 'PAY-3', provider: 'stripe', reason: 'no_credit' }, URL), providerRefusedNotice('anthropic', 'balance', 402),
            ownerNowNotice('Luna', 'Ana', 'o1', URL), ownerBeforeNotice('Luna', 'Ana', 'o1', URL), accessNotice('ADDED', 'Luna', 'o1', URL),
            creditsExhaustedNotice('Luna', { available: 0, needed: 5, autoPay: 'top_up_full', autoPayLimit: 3 }, URL), creditsExpiringNotice(3, '2026-02-15T12:00:00.000Z', 'UTC', URL),
        ];
        for (const text of notices.flatMap(everyText)) expect(text).not.toMatch(/[{}]|undefined|null/);
    });

    it('the button opens the company the notice talks about, and the page itself without companies or outside the front end', () => {
        expect(inAppUrl(companyNoticeLink('billing', 'org 1'))).toBe('/open?company=org%201&to=/billing');
        expect(inAppUrl(companyNoticeLink('credits', null))).toBe('/credits');
        const links = ConfigManager.getInstance().getConfig().EMAIL.LINKS;
        const saved = links.PLANS;
        links.PLANS = 'https://shop.example.org/plans';
        try {
            expect(companyNoticeLink('plans', 'o1')).toBe('https://shop.example.org/plans');
        } finally { links.PLANS = saved; }
    });

    it('every one is sent in the background, and the owner of the SaaS can write its own words', () => {
        const names: string[] = [];
        const bus = { on: ((_event: string, _handler: unknown, options: { mode: string; name: string }) => { names.push(`${options.name} ${options.mode}`); }) as any };
        for (const register of [registerPaymentAttentionNotices, registerAiProviderNotices, registerOrganizationAccessNotices, registerCreditNotices]) register(bus);
        expect(names.every(name => name.endsWith(' async'))).toBe(true);
        expect(new Set(names).size).toBe(10);
        const codes = new Set(noticePreviews().map(preview => preview.notice.code));
        const added = [...Object.values(BILLING_NOTICES), ...Object.values(PAYMENT_ATTENTION_NOTICES), ...Object.values(AI_PROVIDER_NOTICES), ...Object.values(ORGANIZATION_ACCESS_NOTICES),
                       ...Object.values(CREDIT_NOTICES), 'CREDITS_CAP_REACHED', 'CREDITS_AUTO_PAY_FAILED', 'AI_MODEL_BLOCKED'];
        expect(added.filter(code => !codes.has(code))).toEqual([]);
    });
});

describe('a provider of AI that refuses the platform (3.1.27)', () => {
    afterEach(() => { resetProviderRefusals(); jest.restoreAllMocks(); });

    it('a wrong key and an account without money are told; a limit per minute, a bad request or a server down are not', () => {
        expect(refusalOf(401, '')).toBe('key');
        expect(refusalOf(403, 'this key has no permission')).toBe('key');
        expect(refusalOf(402, '')).toBe('balance');
        expect(refusalOf(400, '{"error":{"message":"Your credit balance is too low to access the API"}}')).toBe('balance');
        expect(refusalOf(429, '{"error":{"code":"insufficient_quota"}}')).toBe('balance');
        expect(refusalOf(429, 'You exceeded your current quota, please try again in a minute')).toBeNull();
        expect(refusalOf(400, 'the context is too long')).toBeNull();
        expect(refusalOf(404, 'no such model')).toBeNull();
        expect(refusalOf(500, 'insufficient_quota')).toBeNull();
    });

    it('once a day for each provider and reason', () => {
        const publish = jest.spyOn(eventBus, 'publish').mockResolvedValue(undefined as any);
        const today = new Date('2026-02-15T10:00:00.000Z');
        tellProviderRefusal('openai', 'key', 401, today);
        tellProviderRefusal('openai', 'key', 401, new Date('2026-02-15T23:00:00.000Z'));
        tellProviderRefusal('openai', 'balance', 429, today);
        tellProviderRefusal('anthropic', 'key', 401, today);
        expect(publish).toHaveBeenCalledTimes(3);
        tellProviderRefusal('openai', 'key', 401, new Date('2026-02-16T00:00:01.000Z'));
        expect(publish).toHaveBeenCalledTimes(4);
        expect(publish).toHaveBeenLastCalledWith('ai.provider_refused', expect.objectContaining({ provider: 'openai', reason: 'key', status: 401 }));
    });
});
