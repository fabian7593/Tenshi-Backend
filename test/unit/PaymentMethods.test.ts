import ConfigManager from '@TenshiJS/config/ConfigManager';
import { expiresSoon, isExpired, methodView } from '@TenshiJS/payments/PaymentMethodService';
import { methodReturnUrlOf } from '@TenshiJS/payments/ReturnUrls';
import { StripeProvider, savedAtStripeOf, savedMethodOf } from '@TenshiJS/payments/providers/StripeProvider';
import { FAKE_SETUP_CARDS, FAKE_TOKENS, FakeProvider, fakeCardOf, fakeSavedRef } from '@TenshiJS/payments/providers/FakeProvider';
import { walletDomainOf } from '@TenshiJS/payments/WalletDomains';
import { paymentIdOfEntry, purchasePaymentToResponse } from '@TenshiJS/builtin/credits/dtos/CreditDTO';

/*
    2.1x. The saved payment methods without a database: when a card has expired or expires soon, the wallet of a Stripe card (Apple Pay,
    Google Pay), the calls of the Stripe adapter (SetupIntent, invoice paid with the backup, domain of the wallets), the domain the command
    accepts, the address the page of a provider comes back to, and the payment of a purchase row of the credits history.
*/

interface Call { url: string; method: string; body: string | undefined; headers: Record<string, string> }

function stripeWith(answers: Array<{ status?: number; body?: unknown }>) {
    const calls: Call[] = [];
    const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: String(init?.method), body: init?.body as string | undefined, headers: (init?.headers ?? {}) as Record<string, string> });
        const next = answers.shift();
        if (next === undefined) throw new Error('unexpected call');
        return new Response(JSON.stringify(next.body ?? {}), { status: next.status ?? 200 });
    });
    const stripe = new StripeProvider({ ENABLED: true, SECRET_KEY: 'sk_test_fake', WEBHOOK_SECRET: 'whsec_fake', PUBLISHABLE_KEY: 'pk_test_fake' },
        { timeoutMs: 5000, fetchImpl: fetchImpl as any, now: () => Date.now() });
    return { stripe, calls };
}
const form = (call: Call) => Object.fromEntries(new URLSearchParams(call.body ?? ''));
const customer = { id: 'user-1', email: 'payer@example.com', name: 'Payer' } as any;

describe('the expiry of a saved card', () => {
    const now = new Date('2026-12-12T10:00:00Z');

    it('works until the last day of its month, and expires soon within 30 days', () => {
        expect(isExpired({ exp_month: 12, exp_year: 2026 }, now)).toBe(false);
        expect(expiresSoon({ exp_month: 12, exp_year: 2026 }, now)).toBe(true);
        expect(isExpired({ exp_month: 11, exp_year: 2026 }, now)).toBe(true);
        expect(expiresSoon({ exp_month: 11, exp_year: 2026 }, now)).toBe(false);
        expect(expiresSoon({ exp_month: 2, exp_year: 2027 }, now)).toBe(false);
    });

    it('a method without a date (Tilopay does not say it) never expires', () => {
        expect(isExpired({ exp_month: null, exp_year: null } as any, now)).toBe(false);
        expect(expiresSoon({ exp_month: null, exp_year: null } as any, now)).toBe(false);
    });

    it('the view never shows the ref of the provider', () => {
        const view = methodView({ id: 4, provider: 'stripe', provider_ref: 'pm_secret', provider_customer_ref: 'cus_1', type: 'wallet', brand: 'visa', last4: '4242',
            exp_month: 12, exp_year: 2026, wallet: 'apple_pay', role: 'backup', created_date: now } as any, now);
        expect(view).toEqual(expect.objectContaining({ id: 4, type: 'wallet', wallet: 'apple_pay', role: 'backup', expired: false, expires_soon: true }));
        expect(JSON.stringify(view)).not.toMatch(/pm_secret|cus_1/);
    });
});

describe('a Stripe card from a wallet', () => {
    it('Apple Pay and Google Pay are cards with card.wallet.type', () => {
        const card = (wallet: unknown) => ({ id: 'pm_1', type: 'card', card: { brand: 'visa', last4: '4242', exp_month: 3, exp_year: 2029, wallet } });
        expect(savedMethodOf(card({ type: 'apple_pay' }))).toEqual({ type: 'wallet', brand: 'visa', last4: '4242', wallet: 'apple_pay', expMonth: 3, expYear: 2029 });
        expect(savedMethodOf(card({ type: 'google_pay' }))?.wallet).toBe('google_pay');
        expect(savedMethodOf(card(null))).toEqual(expect.objectContaining({ type: 'card', wallet: null }));
        expect(savedMethodOf(card({ type: 'link' }))).toEqual(expect.objectContaining({ type: 'card', wallet: null }));
    });

    it('the card a subscription keeps: its id and its customer; an id that was not expanded says nothing', () => {
        const method = { id: 'pm_9', customer: 'cus_1', card: { brand: 'visa', last4: '4242', exp_month: 3, exp_year: 2029, wallet: null } };
        expect(savedAtStripeOf(method)).toEqual({ ref: 'pm_9', customerRef: 'cus_1', details: expect.objectContaining({ type: 'card', last4: '4242', expYear: 2029 }) });
        expect(savedAtStripeOf({ ...method, customer: null }, 'cus_2')?.customerRef).toBe('cus_2');
        expect(savedAtStripeOf('pm_9', 'cus_1')).toBeNull();
    });
});

describe('the Stripe adapter of the saved methods', () => {
    it('a SetupIntent off_session for a new customer: nothing is charged, the page gets its client_secret', async () => {
        const { stripe, calls } = stripeWith([{ body: { id: 'cus_9' } }, { body: { id: 'seti_1', client_secret: 'seti_1_secret' } }]);
        const started = await stripe.startSetup({ methodId: 7, idempotencyKey: 'payment_method:7', customer, providerCustomerRef: null, providerSubscriptionId: null, returnUrl: '' });
        expect(calls.map(call => `${call.method} ${new URL(call.url).pathname}`)).toEqual(['POST /v1/customers', 'POST /v1/setup_intents']);
        expect(form(calls[1])).toEqual(expect.objectContaining({ customer: 'cus_9', usage: 'off_session', 'metadata[tenshi_payment_method_id]': '7' }));
        expect(started).toEqual({ setupRef: 'seti_1', providerCustomerRef: 'cus_9',
            nextAction: { type: 'embedded', provider: 'stripe', client_secret: 'seti_1_secret', publishable_key: 'pk_test_fake' } });
    });

    it('the confirmation reads the SetupIntent: succeeded saves the card, processing waits, canceled fails', async () => {
        const intent = (status: string) => ({ body: { id: 'seti_1', status, customer: 'cus_9',
            payment_method: { id: 'pm_7', card: { brand: 'mastercard', last4: '4444', exp_month: 1, exp_year: 2030, wallet: { type: 'google_pay' } } } } });
        const { stripe } = stripeWith([intent('succeeded'), intent('processing'), intent('canceled')]);
        const input = { setupRef: 'seti_1', providerCustomerRef: 'cus_9', customer, params: {} };
        expect(await stripe.confirmSetup(input)).toEqual({ status: 'saved', paymentMethodRef: 'pm_7', providerCustomerRef: 'cus_9',
            details: { type: 'wallet', brand: 'mastercard', last4: '4444', wallet: 'google_pay', expMonth: 1, expYear: 2030 } });
        expect(await stripe.confirmSetup(input)).toEqual({ status: 'pending' });
        expect(await stripe.confirmSetup(input)).toEqual(expect.objectContaining({ status: 'failed' }));
    });

    it('a card saved with its id only is read at Stripe; one Stripe does not have is null', async () => {
        const { stripe, calls } = stripeWith([
            { body: { id: 'pm_1', type: 'card', card: { brand: 'amex', last4: '0005', exp_month: 6, exp_year: 2031, wallet: null } } },
            { status: 404, body: { error: { type: 'invalid_request_error', code: 'resource_missing' } } },
        ]);
        expect(await stripe.describeSavedMethod('pm_1')).toEqual({ type: 'card', brand: 'amex', last4: '0005', wallet: null, expMonth: 6, expYear: 2031 });
        expect(calls.map(call => `${call.method} ${new URL(call.url).pathname}`)).toEqual(['GET /v1/payment_methods/pm_1']);
        expect(await stripe.describeSavedMethod('pm_gone')).toBeNull();
    });

    it('an invoice paid with the backup: paid, or declined (a 402 of Stripe is a refusal, not an error)', async () => {
        const { stripe, calls } = stripeWith([{ body: { id: 'in_1', status: 'paid' } }, { status: 402, body: { error: { type: 'card_error', code: 'card_declined' } } }]);
        expect(await stripe.payInvoice('in_1', 'pm_backup', 'tenshi-backup:in_1')).toEqual({ status: 'paid', reason: null });
        expect(form(calls[0])).toEqual({ payment_method: 'pm_backup', off_session: 'true' });
        expect(new URL(calls[0].url).pathname).toBe('/v1/invoices/in_1/pay');
        expect(await stripe.payInvoice('in_1', 'pm_backup', 'tenshi-backup:in_1')).toEqual({ status: 'failed', reason: 'card_declined' });
    });

    it('the principal of a subscription Stripe renews is its default_payment_method', async () => {
        const { stripe, calls } = stripeWith([{ body: { id: 'sub_1' } }]);
        await stripe.setDefaultPaymentMethod('sub_1', 'pm_7');
        expect(new URL(calls[0].url).pathname).toBe('/v1/subscriptions/sub_1');
        expect(form(calls[0])).toEqual({ default_payment_method: 'pm_7' });
    });

    it('a domain for the wallets: POST /v1/payment_method_domains, with the state of each wallet', async () => {
        const { stripe, calls } = stripeWith([{ body: { id: 'pmd_1', apple_pay: { status: 'active' }, google_pay: { status: 'active' } } }]);
        expect(await stripe.registerDomain('app.example.com')).toEqual({ id: 'pmd_1', applePay: 'active', googlePay: 'active' });
        expect(form(calls[0])).toEqual({ domain_name: 'app.example.com', enabled: 'true' });
    });
});

describe('the domain the command registers', () => {
    it('only a domain name: no scheme, port, path or IP', () => {
        expect(walletDomainOf(' App.Example.com. ')).toBe('app.example.com');
        for (const bad of ['https://app.example.com', 'app.example.com:443', 'app.example.com/pay', '10.0.0.1', 'localhost', '', 42]) {
            expect(walletDomainOf(bad)).toBeNull();
        }
    });
});

describe('where the page of a provider comes back after saving a card', () => {
    const payments = ConfigManager.getInstance().getConfig().PAYMENTS;
    const saved = { RETURN_URL: payments.RETURN_URL, METHODS_RETURN_URL: payments.METHODS_RETURN_URL };
    afterAll(() => { Object.assign(payments, saved); });

    it('the payment methods page of the web, with the id of the method; at the domain of a company only the origin changes', () => {
        Object.assign(payments, { RETURN_URL: 'http://localhost:3001/billing/return', METHODS_RETURN_URL: '' });
        expect(methodReturnUrlOf(null, 15)).toBe('http://localhost:3001/billing/payment-methods?added=15');
        expect(methodReturnUrlOf('app.acme.com', 15)).toBe('https://app.acme.com/billing/payment-methods?added=15');
        Object.assign(payments, { METHODS_RETURN_URL: 'https://web.example.com/cards?tab=1' });
        expect(methodReturnUrlOf(null, 3)).toBe('https://web.example.com/cards?tab=1&added=3');
    });
});

describe('the payment of a purchase row of the credits history', () => {
    it('only a purchase row with a reference payment:<id> has one', () => {
        expect(paymentIdOfEntry({ type: 'purchase', reference: 'payment:812' })).toBe(812);
        expect(paymentIdOfEntry({ type: 'grant', reference: 'payment:812' })).toBeNull();
        expect(paymentIdOfEntry({ type: 'purchase', reference: 'admin:1' })).toBeNull();
    });

    it('minor units with their text, the card that paid, and the receipt only when the viewer may read it', () => {
        const payment = { id: 812, reference: 'pay_1', amount: '150', currency: 'USD', status: 'succeeded',
                          metadata: JSON.stringify({ payment_method: { type: 'card', brand: 'visa', last4: '4242' } }) } as any;
        expect(purchasePaymentToResponse(payment, 77)).toEqual({ id: 812, reference: 'pay_1', amount: 150, amount_display: '1.50', currency: 'USD',
            status: 'succeeded', method: { type: 'card', brand: 'visa', last4: '4242' }, receipt_id: 77 });
        expect(purchasePaymentToResponse({ ...payment, metadata: null }, null)).toEqual(expect.objectContaining({ method: null, receipt_id: null }));
    });
});

describe('the fake provider saves another test card each time', () => {
    const fake = new FakeProvider({ ENABLED: true }, { timeoutMs: 1, now: () => Date.UTC(2026, 11, 12) });
    const customer = { email: 'a@example.com', name: 'A' } as any;
    const back = async (methodId: number) => new URL(((await fake.startSetup({ methodId, idempotencyKey: `k${methodId}`, customer, providerCustomerRef: null,
        providerSubscriptionId: null, returnUrl: `https://app.example.com/billing/payment-methods?added=${methodId}` })).nextAction as any).url as string).searchParams;

    it('the return carries the token and the next test card, by the id of the method', async () => {
        const cards = await Promise.all([1, 2, 3, 4, 5].map(back));
        expect(cards.map(card => card.get('token'))).toEqual(Array(5).fill(FAKE_TOKENS.SUCCESS));
        expect(new Set(cards.map(card => `${card.get('brand')} ${card.get('last-digits')} ${card.get('wallet')}`)).size).toBe(FAKE_SETUP_CARDS.length);
        const card = (query: URLSearchParams) => [query.get('brand'), query.get('last-digits'), query.get('wallet')];
        expect(card(await back(6))).toEqual(card(await back(1)));
    });

    it('each card is its own ref (the visa 4242 keeps the plain token), and the ref says the card back', async () => {
        expect(fakeSavedRef(FAKE_TOKENS.SUCCESS, 'visa', '4242', null)).toBe(FAKE_TOKENS.SUCCESS);
        expect(fakeSavedRef(FAKE_TOKENS.SUCCESS, 'mastercard', '3222', 'apple_pay')).toBe('fake_tok_success.mastercard.3222.apple_pay');
        expect(fakeSavedRef(FAKE_TOKENS.DECLINE, 'visa', '0341', 'google_pay')).toBe(FAKE_TOKENS.DECLINE);
        expect(fakeCardOf('fake_tok_success.mastercard.3222.apple_pay')).toEqual({ token: FAKE_TOKENS.SUCCESS, brand: 'mastercard', last4: '3222', wallet: 'apple_pay' });
        expect(fakeCardOf(FAKE_TOKENS.DECLINE)).toEqual({ token: FAKE_TOKENS.DECLINE, brand: 'visa', last4: '0341', wallet: null });

        const saved = await fake.confirmSetup({ setupRef: null, providerCustomerRef: null, customer,
            params: { token: FAKE_TOKENS.SUCCESS, brand: 'amex', 'last-digits': '0005' } });
        expect(saved).toEqual(expect.objectContaining({ status: 'saved', paymentMethodRef: 'fake_tok_success.amex.0005' }));
        expect(await fake.describeSavedMethod('fake_tok_success.amex.0005')).toEqual({ type: 'card', brand: 'amex', last4: '0005', wallet: null, expMonth: 12, expYear: 2029 });
        expect(await fake.describeSavedMethod('pm_not_fake')).toBeNull();
    });

    it('a renewal charged to a saved card pays by its token and tells that card', async () => {
        const paid = await fake.chargeRecurring({ idempotencyKey: 'renewal:1', amount: 700, currency: 'USD', paymentMethodRef: 'fake_tok_success.amex.0005' } as any);
        expect(paid).toEqual(expect.objectContaining({ status: 'succeeded', paymentMethodRef: 'fake_tok_success.amex.0005', paymentMethod: { brand: 'amex', last4: '0005' } }));
        const declined = await fake.chargeRecurring({ idempotencyKey: 'renewal:2', amount: 700, currency: 'USD', paymentMethodRef: FAKE_TOKENS.DECLINE } as any);
        expect(declined.status).toBe('failed');
    });
});
