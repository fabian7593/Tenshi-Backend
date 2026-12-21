import { createHmac } from 'crypto';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { PaymentError } from '@TenshiJS/payments/PaymentErrors';
import { assertPositiveMinorAmount, currencyDecimals, formatAmount, fromDecimalString, isCurrencyCode, isMinorAmount, toDecimalString } from '@TenshiJS/payments/Money';
import {
    hexEquals, parseSignatureHeader, signatureHeader, signTimestamped, timestampedSignatureProblem, verifyTimestampedSignature,
} from '@TenshiJS/security/HmacSignature';
import { missingProviderKeys, resolvePaymentProvider } from '@TenshiJS/payments/PaymentConfig';
import { PaymentProviderFactory } from '@TenshiJS/payments/PaymentProviderFactory';
import { callProvider, headerValue, parseJsonBody } from '@TenshiJS/payments/PaymentHttp';
import { FakeProvider, FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { ManualProvider } from '@TenshiJS/payments/providers/ManualProvider';
import { StripeProvider } from '@TenshiJS/payments/providers/StripeProvider';
import { PayPalProvider } from '@TenshiJS/payments/providers/PayPalProvider';
import { TilopayProvider } from '@TenshiJS/payments/providers/TilopayProvider';
import { CreatePaymentInput } from '@TenshiJS/payments/PaymentTypes';
import {
    CHECKOUT_RESULTS, checkoutEvent, checkoutPage, checkoutToken, checkoutTokenMatches, closedPage, fakeCheckoutUrl, outcomeOf, payableStatus, sentPage,
} from '@TenshiJS/payments/providers/FakeCheckout';

/*
    The shared pieces of the payments: money in minor units, the timestamped HMAC signatures, which
    provider can be used (PaymentConfig and the factory), the HTTP helper, and the two adapters that
    call nobody (Fake and Manual).
*/

async function errorOf(promise: Promise<unknown> | (() => unknown)): Promise<PaymentError> {
    const run = typeof promise === 'function' ? Promise.resolve().then(promise) : promise;
    const error = await run.then(() => null, (failure) => failure);
    expect(error).toBeInstanceOf(PaymentError);
    return error;
}

function input(extra: Partial<CreatePaymentInput> = {}): CreatePaymentInput {
    return {
        paymentId: 3, reference: 'PAY-BASIC001', amount: 700, currency: 'USD', flow: 'direct', description: 'Pro plan',
        customer: { id: 'u1', email: 'ana@example.com' }, returnUrl: 'https://front.example.com/return', cancelUrl: 'https://front.example.com/cancel',
        idempotencyKey: 'idem-b-1', ...extra,
    };
}

describe('Money: integers in minor units', () => {
    it('knows ISO 4217 codes and their decimals', () => {
        expect(isCurrencyCode('USD')).toBe(true);
        expect(isCurrencyCode('usd')).toBe(false);
        expect(isCurrencyCode('US')).toBe(false);
        expect(isCurrencyCode(840)).toBe(false);
        expect(currencyDecimals('USD')).toBe(2);
        expect(currencyDecimals('CRC')).toBe(2);
        expect(currencyDecimals('jpy')).toBe(0);
        expect(currencyDecimals('BHD')).toBe(3);
    });

    it('accepts only whole, safe, non-negative amounts', () => {
        expect(isMinorAmount(700)).toBe(true);
        expect(isMinorAmount(0)).toBe(true);
        expect(isMinorAmount(-1)).toBe(false);
        expect(isMinorAmount(6.99)).toBe(false);
        expect(isMinorAmount('700')).toBe(false);
        expect(isMinorAmount(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
        expect(assertPositiveMinorAmount(700)).toBe(700);
        for (const wrong of [0, -5, 7.5, '700', null]) {
            expect(() => assertPositiveMinorAmount(wrong, 'The price')).toThrow(/The price must be a positive whole number/);
        }
    });

    it('converts to and from the decimal texts of the providers', () => {
        expect(toDecimalString(700, 'USD')).toBe('7.00');
        expect(toDecimalString(5, 'USD')).toBe('0.05');
        expect(toDecimalString(0, 'USD')).toBe('0.00');
        expect(toDecimalString(-250, 'USD')).toBe('-2.50');
        expect(toDecimalString(1000, 'JPY')).toBe('1000');
        expect(toDecimalString(1500, 'BHD')).toBe('1.500');
        expect(fromDecimalString('7.00', 'USD')).toBe(700);
        expect(fromDecimalString(' 7 ', 'USD')).toBe(700);
        expect(fromDecimalString('7.5', 'USD')).toBe(750);
        expect(fromDecimalString('1000', 'JPY')).toBe(1000);
        expect(fromDecimalString('1.500', 'BHD')).toBe(1500);
        for (const [text, currency] of [['1.5', 'JPY'], ['7.001', 'USD'], ['abc', 'USD'], ['-1.00', 'USD'], ['', 'USD']]) {
            expect(() => fromDecimalString(text, currency)).toThrow(PaymentError);
        }
        expect(() => fromDecimalString(undefined as any, 'USD')).toThrow(PaymentError);
        expect(formatAmount(700, 'USD')).toBe('7.00 USD');
    });
});

describe('HmacSignature: t=<timestamp>,v1=<HMAC-SHA256 of "<t>.<body>">', () => {
    const secret = 'whsec_vector_secret';
    const body = '{"id":"evt_1","type":"payment.succeeded"}';
    const timestamp = 1_767_225_600;
    const expected = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

    it('signs like the documented scheme, as text or as bytes', () => {
        expect(signTimestamped(secret, timestamp, body)).toBe(expected);
        expect(signTimestamped(secret, timestamp, Buffer.from(body))).toBe(expected);
        expect(signatureHeader(secret, body, timestamp)).toBe(`t=${timestamp},v1=${expected}`);
        expect(signatureHeader(secret, body)).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    });

    it('reads the header parts and ignores the rest', () => {
        expect(parseSignatureHeader(`t=${timestamp}, v1=${expected.toUpperCase()},v0=abc,v1=short,junk,=x`))
            .toEqual({ timestamp, signatures: [expected] });
        expect(parseSignatureHeader(undefined)).toEqual({ timestamp: null, signatures: [] });
        expect(parseSignatureHeader('t=soon,v1=' + expected)).toEqual({ timestamp: null, signatures: [expected] });
    });

    it('compares hex in constant time', () => {
        expect(hexEquals(expected, expected)).toBe(true);
        expect(hexEquals(expected, expected.slice(0, 62))).toBe(false);
        expect(hexEquals('', '')).toBe(false);
        expect(hexEquals(expected, '0'.repeat(64))).toBe(false);
    });

    it('says why a signature is refused', () => {
        const header = `t=${timestamp},v1=${expected}`;
        const check = (extra: Record<string, unknown>) => timestampedSignatureProblem({ payload: body, header, secret, nowSeconds: timestamp, ...extra } as any);
        expect(check({})).toBeNull();
        expect(check({ secret: '' })).toMatch(/no secret/);
        expect(check({ header: 'v1=abc' })).toMatch(/missing or malformed/);
        expect(check({ header: `t=${timestamp}` })).toMatch(/missing or malformed/);
        expect(check({ nowSeconds: timestamp + 301 })).toMatch(/tolerance/);
        expect(check({ nowSeconds: timestamp - 301 })).toMatch(/tolerance/);
        expect(check({ nowSeconds: timestamp + 10_000, toleranceSeconds: 0 })).toBeNull();
        expect(check({ payload: body + ' ' })).toMatch(/does not match/);
        // While a secret is rotated the header may carry two signatures: any of them may match
        expect(check({ header: `t=${timestamp},v1=${'0'.repeat(64)},v1=${expected}` })).toBeNull();
        expect(verifyTimestampedSignature({ payload: body, header, secret, nowSeconds: timestamp })).toBe(true);
        expect(verifyTimestampedSignature({ payload: body, header, secret: 'other', nowSeconds: timestamp })).toBe(false);
        // Without nowSeconds the clock of the process is used
        expect(verifyTimestampedSignature({ payload: body, header: signatureHeader(secret, body), secret })).toBe(true);
    });
});

describe('PaymentConfig and PaymentProviderFactory: which provider can be used now', () => {
    const config = ConfigManager.getInstance().getConfig();
    let saved: string;

    beforeEach(() => {
        saved = JSON.stringify(config.PAYMENTS);
        config.MODULES.payments = true;
        config.PAYMENTS.TIMEOUT_MS = 15000;
        config.PAYMENTS.PROVIDERS = {
            FAKE: { ENABLED: true, WEBHOOK_SECRET: 'dev-only-fake-secret-for-tests' },
            MANUAL: { ENABLED: true, METHODS: {} },
            STRIPE: { ENABLED: false, SECRET_KEY: '', WEBHOOK_SECRET: '' },
        };
        PaymentProviderFactory.reset();
    });

    afterEach(() => {
        config.PAYMENTS = JSON.parse(saved);
        PaymentProviderFactory.reset();
    });

    it('resolves a provider that is on and configured', () => {
        expect(resolvePaymentProvider(config.PAYMENTS, ' FAKE ')).toEqual({ name: 'fake', settings: config.PAYMENTS.PROVIDERS.FAKE, timeoutMs: 15000 });
        config.PAYMENTS.TIMEOUT_MS = 0;
        expect(resolvePaymentProvider(config.PAYMENTS, 'manual').timeoutMs).toBe(15000);
    });

    it('says why a provider cannot be used, with the key and its variable (never a value)', async () => {
        expect((await errorOf(() => resolvePaymentProvider(config.PAYMENTS, 'bitcoin'))).code).toBe('unknown_provider');
        expect((await errorOf(() => resolvePaymentProvider(config.PAYMENTS, undefined as any))).code).toBe('unknown_provider');
        const off = await errorOf(() => resolvePaymentProvider(config.PAYMENTS, 'stripe'));
        expect(off.code).toBe('disabled');
        expect(off.message).toContain('PAYMENTS.PROVIDERS.STRIPE.ENABLED');
        expect((await errorOf(() => resolvePaymentProvider(config.PAYMENTS, 'paypal'))).code).toBe('disabled');

        config.PAYMENTS.PROVIDERS.STRIPE = { ENABLED: true, SECRET_KEY: 'sk_test_fake', WEBHOOK_SECRET: ' ' };
        const missing = await errorOf(() => resolvePaymentProvider(config.PAYMENTS, 'stripe'));
        expect(missing.code).toBe('not_configured');
        expect(missing.message).toContain('TENSHI_PAYMENTS_STRIPE_WEBHOOK_SECRET');
        expect(missing.message).not.toContain('sk_test_fake');

        config.MODULES.payments = false;
        expect((await errorOf(() => resolvePaymentProvider(config.PAYMENTS, 'fake'))).code).toBe('disabled');
        expect((await errorOf(() => resolvePaymentProvider(null as any, 'fake'))).code).toBe('disabled');
    });

    it('lists the missing keys of each provider', () => {
        expect(missingProviderKeys('PAYPAL', { ENABLED: true, CLIENT_ID: 'x' })).toEqual([
            'PAYMENTS.PROVIDERS.PAYPAL.CLIENT_SECRET is empty (set TENSHI_PAYMENTS_PAYPAL_CLIENT_SECRET)',
            'PAYMENTS.PROVIDERS.PAYPAL.WEBHOOK_ID is empty (set TENSHI_PAYMENTS_PAYPAL_WEBHOOK_ID)',
        ]);
        expect(missingProviderKeys('TILOPAY', undefined)).toHaveLength(3);
        expect(missingProviderKeys('MANUAL', { ENABLED: true })).toEqual([]);
        expect(missingProviderKeys('OTHER', { ENABLED: true })).toEqual([]);
    });

    it('creates the adapter of each provider', async () => {
        const settings = { ENABLED: true };
        expect(PaymentProviderFactory.create({ name: 'fake', settings, timeoutMs: 1 })).toBeInstanceOf(FakeProvider);
        expect(PaymentProviderFactory.create({ name: 'stripe', settings, timeoutMs: 1 })).toBeInstanceOf(StripeProvider);
        expect(PaymentProviderFactory.create({ name: 'paypal', settings, timeoutMs: 1 })).toBeInstanceOf(PayPalProvider);
        expect(PaymentProviderFactory.create({ name: 'tilopay', settings, timeoutMs: 1 })).toBeInstanceOf(TilopayProvider);
        expect(PaymentProviderFactory.create({ name: 'manual', settings, timeoutMs: 1 })).toBeInstanceOf(ManualProvider);
        expect((await errorOf(() => PaymentProviderFactory.create({ name: 'other', settings, timeoutMs: 1 }))).code).toBe('unknown_provider');
    });

    it('reuses the adapter while the settings stay the same, and builds a new one when they change', () => {
        const first = PaymentProviderFactory.forName('fake');
        expect(first).toBeInstanceOf(FakeProvider);
        expect(PaymentProviderFactory.forName('Fake')).toBe(first);
        config.PAYMENTS.PROVIDERS.FAKE.CHECKOUT_URL = 'https://checkout.fake.invalid/other';
        const changed = PaymentProviderFactory.forName('fake');
        expect(changed).not.toBe(first);
        PaymentProviderFactory.clearCache();
        expect(PaymentProviderFactory.forName('fake')).not.toBe(changed);
        expect(() => PaymentProviderFactory.forName(undefined as any)).toThrow(PaymentError);
    });

    it('a replacement (useProvider) is used, but a provider turned off still answers disabled', () => {
        const double = new ManualProvider({ ENABLED: true, METHODS: {} }, { timeoutMs: 1 });
        PaymentProviderFactory.useProvider('FAKE', double);
        expect(PaymentProviderFactory.forName('fake')).toBe(double);
        PaymentProviderFactory.clearCache();
        expect(PaymentProviderFactory.forName('fake')).toBe(double);
        config.PAYMENTS.PROVIDERS.FAKE.ENABLED = false;
        expect(() => PaymentProviderFactory.forName('fake')).toThrow(/turned off/);
        config.PAYMENTS.PROVIDERS.FAKE.ENABLED = true;
        PaymentProviderFactory.useProvider('fake', null);
        expect(PaymentProviderFactory.forName('fake')).toBeInstanceOf(FakeProvider);
    });
});

describe('PaymentHttp: calls to the providers', () => {
    const answer = (status: number, text: string) => jest.fn(async () => new Response(text, { status }));

    it('sends JSON, forms or nothing, with Accept JSON', async () => {
        const fetchImpl = jest.fn(async (_url: string, _init?: RequestInit) => new Response('{"ok":true}', { status: 200 }));
        expect(await callProvider('https://p.example.com/a', { json: { a: 1 }, timeoutMs: 100, provider: 'P' }, fetchImpl as any)).toEqual({ ok: true });
        await callProvider('https://p.example.com/b', { form: { a: '1', b: 'x y' }, timeoutMs: 100, provider: 'P', headers: { 'X-One': '1' } }, fetchImpl as any);
        await callProvider('https://p.example.com/c', { timeoutMs: 100, provider: 'P' }, fetchImpl as any);
        await callProvider('https://p.example.com/d', { method: 'DELETE', timeoutMs: 100, provider: 'P' }, fetchImpl as any);
        const inits = fetchImpl.mock.calls.map(call => call[1] as any);
        expect(inits[0]).toMatchObject({ method: 'POST', body: '{"a":1}', headers: { Accept: 'application/json', 'Content-Type': 'application/json' } });
        expect(inits[1]).toMatchObject({ method: 'POST', body: 'a=1&b=x+y', headers: { 'X-One': '1', 'Content-Type': 'application/x-www-form-urlencoded' } });
        expect(inits[2]).toMatchObject({ method: 'GET', body: undefined });
        expect(inits[3].method).toBe('DELETE');
        expect(inits[0].signal).toBeDefined();
    });

    it('an empty answer is an empty object', async () => {
        expect(await callProvider('https://p.example.com/', { timeoutMs: 100, provider: 'P' }, answer(200, '') as any)).toEqual({});
    });

    it('reports the provider error code of the usual shapes, never the body', async () => {
        const failure = async (status: number, body: unknown) =>
            errorOf(callProvider('https://p.example.com/x?secret=1', { timeoutMs: 100, provider: 'P' }, answer(status, JSON.stringify(body)) as any));
        expect((await failure(400, { error: { code: 'resource_missing' } })).message).toBe('P at p.example.com answered 400 (resource_missing)');
        expect((await failure(400, { error: { type: 'invalid_request_error' } })).message).toContain('(invalid_request_error)');
        expect((await failure(422, { name: 'UNPROCESSABLE_ENTITY' })).message).toContain('(UNPROCESSABLE_ENTITY)');
        expect((await failure(401, { error: 'invalid_client' })).message).toContain('(invalid_client)');
        expect((await failure(403, { type: '403' })).message).toContain('(403)');
        expect((await failure(500, { message: 'boom' })).message).toBe('P at p.example.com answered 500');
        expect((await failure(500, { error: { code: '' } })).message).toBe('P at p.example.com answered 500');
        expect((await failure(500, { error: { code: 'x'.repeat(100) } })).message).toContain(`(${'x'.repeat(60)})`);
    });

    it('an address that is not a URL, and a provider that cannot be reached', async () => {
        const refused = jest.fn(async () => { throw new Error('ECONNREFUSED 10.0.0.1'); });
        const error = await errorOf(callProvider('not a url', { timeoutMs: 100, provider: 'P' }, refused as any));
        expect(error.message).toBe('P at an invalid address failed: it cannot be reached');
    });

    it('reads headers and JSON bodies of webhooks', async () => {
        expect(headerValue({ 'x-a': ['1', '2'] }, 'X-A')).toBe('1');
        expect(headerValue({ 'x-a': [] as any }, 'x-a')).toBe('');
        expect(headerValue({ 'x-b': 'v' }, 'x-b')).toBe('v');
        expect(headerValue({}, 'x-c')).toBe('');
        expect(parseJsonBody(Buffer.from('{"a":1}'), 'P')).toEqual({ a: 1 });
        expect((await errorOf(() => parseJsonBody(Buffer.from('5'), 'P'))).code).toBe('invalid_request');
        expect((await errorOf(() => parseJsonBody(Buffer.from('null'), 'P'))).code).toBe('invalid_request');
        expect((await errorOf(() => parseJsonBody(Buffer.from('{oops'), 'P'))).code).toBe('invalid_request');
    });
});

describe('FakeProvider: the four flows and signed webhooks, without network', () => {
    const SECRET = 'dev-only-fake-secret-for-tests';
    const NOW = 1_767_225_600_000;
    /** COMPANY.BACKEND_HOST without its trailing slash: where the default checkout pages are */
    const BACKEND = String(ConfigManager.getInstance().getConfig().COMPANY.BACKEND_HOST).replace(/\/+$/, '');
    const fake = (settings: Record<string, unknown> = {}) => new FakeProvider({ ENABLED: true, WEBHOOK_SECRET: SECRET, ...settings }, { timeoutMs: 1, now: () => NOW });

    beforeEach(() => FakeProvider.resetStates());

    it('declares the four flows and renewals with a saved method', () => {
        expect(fake().capabilities()).toEqual({
            flows: ['direct', 'redirect', 'embedded', 'manual'], refunds: true, partialRefunds: true, subscriptions: false, recurringCharges: true, setupPaymentMethod: true, webhooks: 'signed',
        });
    });

    it('direct: the token decides the outcome', async () => {
        const provider = fake();
        const paid = await provider.createPayment(input({ paymentMethodToken: FAKE_TOKENS.SUCCESS }));
        expect(paid).toMatchObject({ status: 'succeeded', nextAction: { type: 'none' }, paymentMethodRef: FAKE_TOKENS.SUCCESS });
        expect(paid.providerPaymentId).toMatch(/^fake_pay_/);
        const threeDs = await provider.createPayment(input({ paymentMethodToken: FAKE_TOKENS.THREE_DS }));
        expect(threeDs).toMatchObject({ status: 'requires_action', nextAction: { type: 'authenticate', provider: 'fake', client_secret: `${threeDs.providerPaymentId}_secret_fake` } });
        // Without CHECKOUT_URL the page is the one this backend serves
        expect((threeDs.nextAction as any).url).toBe(`${BACKEND}/payments/fake/checkout/3ds?payment=${threeDs.providerPaymentId}`);
        expect(await provider.createPayment(input({ paymentMethodToken: FAKE_TOKENS.DECLINE }))).toMatchObject({ status: 'failed', failureReason: 'card_declined' });
        expect((await errorOf(provider.createPayment(input({ paymentMethodToken: 'tok_other' })))).message).toContain(FAKE_TOKENS.SUCCESS);
        expect((await errorOf(provider.createPayment(input({ paymentMethodToken: undefined })))).code).toBe('invalid_request');
        expect(await provider.retrievePayment(paid.providerPaymentId!)).toEqual({ status: 'succeeded' });
        expect(await provider.confirmPayment(threeDs.providerPaymentId!)).toEqual({ status: 'requires_action' });
        expect(await provider.retrievePayment('fake_pay_unknown')).toEqual({ status: 'pending' });
    });

    it('redirect, embedded and manual wait for a webhook or an admin', async () => {
        const provider = fake({ CHECKOUT_URL: 'https://checkout.fake.invalid/custom/' });
        const redirect = await provider.createPayment(input({ flow: 'redirect', reference: 'PAY A&B' }));
        expect(redirect.status).toBe('pending');
        expect(redirect.nextAction).toEqual({ type: 'redirect', url: `https://checkout.fake.invalid/custom?payment=${redirect.providerPaymentId}&reference=PAY%20A%26B` });
        const embedded = await provider.createPayment(input({ flow: 'embedded' }));
        expect(embedded.nextAction).toEqual({ type: 'embedded', provider: 'fake', client_secret: `${embedded.providerPaymentId}_secret_fake`,
                                              iframe_url: `https://checkout.fake.invalid/custom/embedded?payment=${embedded.providerPaymentId}` });
        const manual = await provider.createPayment(input({ flow: 'manual' }));
        expect(manual.nextAction).toMatchObject({ type: 'manual_instructions', method: 'FAKE_TRANSFER', reference: 'PAY-BASIC001', amount: 700,
                                                  currency: 'USD', amount_display: '7.00 USD', upload_url: '/me/payments/3/proof' });
        await provider.cancelPayment(redirect.providerPaymentId!);
        expect(await provider.retrievePayment(redirect.providerPaymentId!)).toEqual({ status: 'canceled' });
    });

    it('charges renewals with the saved method and refunds (a reason fake_fail is refused)', async () => {
        const provider = fake();
        expect((await provider.chargeRecurring({ ...input(), paymentMethodRef: FAKE_TOKENS.SUCCESS })).status).toBe('succeeded');
        expect((await provider.chargeRecurring({ ...input(), paymentMethodRef: FAKE_TOKENS.DECLINE })).status).toBe('failed');
        const refundInput = { providerPaymentId: 'fake_pay_1', amount: 100, currency: 'USD', full: false, reason: null, idempotencyKey: 'r', reference: 'PAY-1' };
        expect(await provider.refund(refundInput)).toMatchObject({ status: 'succeeded', providerRefundId: expect.stringMatching(/^fake_re_/) });
        expect(await provider.refund({ ...refundInput, reason: 'fake_fail' })).toEqual({ providerRefundId: null, status: 'failed', failureReason: 'refund_declined' });
    });

    it('checks the Fake-Signature and maps the events', async () => {
        const provider = fake();
        const created = await provider.createPayment(input({ flow: 'redirect' }));
        const send = (type: string, data: Record<string, unknown>, secret: string = SECRET, timestamp: number = NOW / 1000) => {
            const { body, headers } = FakeProvider.signedWebhook(secret, { id: `evt_${type}`, type, data }, timestamp);
            return provider.parseWebhook({ rawBody: Buffer.from(body), headers });
        };
        const data = { payment_id: created.providerPaymentId, reference: 'PAY-BASIC001', amount: 700, currency: 'USD' };
        expect(await send('payment.succeeded', data)).toEqual([{
            eventId: 'evt_payment.succeeded', type: 'payment.succeeded', kind: 'payment', status: 'succeeded', failureReason: null,
            providerPaymentId: created.providerPaymentId, reference: 'PAY-BASIC001', amount: 700, currency: 'USD', providerSubscriptionId: null,
            paymentMethodRef: null, paymentMethod: null,
        }]);
        expect(await provider.retrievePayment(created.providerPaymentId!)).toEqual({ status: 'succeeded' });
        expect((await send('payment.failed', { ...data, reason: 'insufficient_funds' }))[0]).toMatchObject({ status: 'failed', failureReason: 'insufficient_funds' });
        expect((await send('payment.canceled', {}))[0]).toMatchObject({ status: 'canceled', providerPaymentId: null, reference: null, amount: null, currency: null });
        expect((await send('refund.succeeded', { ...data, refund_amount: 250, refund_id: 'fake_re_9' }))[0])
            .toMatchObject({ kind: 'refund', refundAmount: 250, providerRefundId: 'fake_re_9' });
        expect((await send('refund.succeeded', {}))[0]).toMatchObject({ kind: 'refund', refundAmount: 0, providerRefundId: null });
        expect((await send('subscription.renewed', { subscription_id: 'fake_sub_1', amount: 700 }))[0])
            .toMatchObject({ kind: 'subscription_renewed', status: 'succeeded', providerSubscriptionId: 'fake_sub_1' });
        expect((await send('subscription.failed', { subscription_id: 'fake_sub_1' }))[0]).toMatchObject({ kind: 'subscription_failed', status: 'failed' });
        expect((await send('subscription.canceled', { subscription_id: 'fake_sub_1' }))[0].kind).toBe('subscription_canceled');
        expect((await send('something.else', data))[0].kind).toBe('ignored');

        expect((await errorOf(send('payment.succeeded', data, 'wrong-secret'))).code).toBe('invalid_signature');
        expect((await errorOf(send('payment.succeeded', data, SECRET, NOW / 1000 - 600))).message).toContain('tolerance');
        const noId = JSON.stringify({ type: 'payment.succeeded', data });
        const signed = FakeProvider.signedWebhook(SECRET, { id: '', type: 'x', data: {} }, NOW / 1000);
        expect((await errorOf(provider.parseWebhook({ rawBody: Buffer.from(noId), headers: { 'fake-signature': `t=${NOW / 1000},v1=${signTimestamped(SECRET, NOW / 1000, noId)}` } }))).code)
            .toBe('invalid_request');
        expect((await errorOf(provider.parseWebhook({ rawBody: Buffer.from(signed.body), headers: signed.headers }))).code).toBe('invalid_request');
        // Without data the event still has its id and type
        const bare = JSON.stringify({ id: 'evt_bare', type: 'payment.succeeded' });
        expect((await provider.parseWebhook({ rawBody: Buffer.from(bare), headers: { 'fake-signature': signatureHeaderFor(bare) } }))[0])
            .toMatchObject({ eventId: 'evt_bare', providerPaymentId: null });

        function signatureHeaderFor(text: string) {
            return `t=${NOW / 1000},v1=${signTimestamped(SECRET, NOW / 1000, text)}`;
        }
    });

    it('a fake provider without WEBHOOK_SECRET refuses every webhook; the default checkout url is used', async () => {
        const provider = new FakeProvider({ ENABLED: true }, { timeoutMs: 1 });
        const { body, headers } = FakeProvider.signedWebhook(SECRET, { id: 'evt_1', type: 'payment.succeeded', data: {} });
        expect((await errorOf(provider.parseWebhook({ rawBody: Buffer.from(body), headers }))).message).toContain('no secret');
        expect(((await provider.createPayment(input({ flow: 'redirect' }))).nextAction as any).url.startsWith(`${BACKEND}/payments/fake/checkout?payment=`)).toBe(true);
    });
});

describe('ManualProvider: instructions from the configuration, decided by an admin', () => {
    const METHODS = {
        SINPE_MOVIL: { ENABLED: true, LABEL: 'SINPE Movil', PHONE: '8888-0000', ACCOUNT_NAME: 'Empresa Ejemplo S.A.', ORDER: 1, EXTRA: { nested: true } },
        BANK_TRANSFER: { ENABLED: true, LABEL: 'Bank transfer', IBAN: 'CR00000000000000000000' },
        CASH: { ENABLED: false, LABEL: 'Cash' },
    };
    const manual = (methods: unknown = METHODS) => new ManualProvider({ ENABLED: true, METHODS: methods }, { timeoutMs: 1 });

    it('declares only the manual flow and refunds registered by hand', async () => {
        const provider = manual();
        expect(provider.capabilities()).toEqual({ flows: ['manual'], refunds: true, partialRefunds: true, subscriptions: false, recurringCharges: false, setupPaymentMethod: false, webhooks: 'none' });
        expect(provider.enabledMethods()).toEqual(['SINPE_MOVIL', 'BANK_TRANSFER']);
        expect(manual(null).enabledMethods()).toEqual([]);
        expect(await provider.retrievePayment()).toEqual({ status: 'pending' });
        expect(await provider.confirmPayment()).toEqual({ status: 'pending' });
        await provider.cancelPayment();
        expect(await provider.refund({ providerPaymentId: '', amount: 1, currency: 'USD', full: true, reason: null, idempotencyKey: 'r', reference: 'PAY-1' }))
            .toEqual({ providerRefundId: null, status: 'succeeded' });
        expect((await errorOf(provider.parseWebhook())).code).toBe('unknown_provider');
    });

    it('answers the instructions of the chosen method (the first one by default)', async () => {
        const provider = manual();
        expect(await provider.createPayment(input({ flow: 'manual' }))).toEqual({
            providerPaymentId: null, status: 'pending',
            nextAction: {
                type: 'manual_instructions', method: 'SINPE_MOVIL', reference: 'PAY-BASIC001', amount: 700, currency: 'USD', amount_display: '7.00 USD',
                instructions: { label: 'SINPE Movil', phone: '8888-0000', account_name: 'Empresa Ejemplo S.A.', order: '1' }, upload_url: '/me/payments/3/proof',
            },
        });
        expect(((await provider.createPayment(input({ flow: 'manual', manualMethod: 'bank_transfer' }))).nextAction as any).instructions)
            .toEqual({ label: 'Bank transfer', iban: 'CR00000000000000000000' });
        // A method written in lower case in the configuration
        const lower = manual({ sinpe: { ENABLED: true, PHONE: '1' } });
        expect(((await lower.createPayment(input({ flow: 'manual' }))).nextAction as any)).toMatchObject({ method: 'SINPE', instructions: { phone: '1' } });
    });

    it('refuses a method that is unknown or turned off, and says which ones exist', async () => {
        const refused = await errorOf(manual().createPayment(input({ flow: 'manual', manualMethod: 'CASH' })));
        expect(refused.code).toBe('invalid_request');
        expect(refused.message).toContain('SINPE_MOVIL, BANK_TRANSFER');
        expect((await errorOf(manual({}).createPayment(input({ flow: 'manual' })))).message).toContain('(none');
    });
});

describe('"to reconcile": the state unknown and the lookups of the providers', () => {
    const { PAYMENT_TRANSITIONS: transitions, canTransition: can } = require('@TenshiJS/payments/PaymentStateMachine');
    const { isAmbiguousProviderError } = require('@TenshiJS/payments/PaymentErrors');
    const { FAKE_REFUND_REASONS } = require('@TenshiJS/payments/providers/FakeProvider');

    /** A fetch double that answers [answers] in order. */
    const fetchOf = (answers: Array<{ status?: number; body?: unknown }>) => {
        const urls: string[] = [];
        const impl = jest.fn(async (url: string) => {
            urls.push(url);
            const next = answers.shift();
            if (!next) throw new Error('unexpected call');
            return new Response(JSON.stringify(next.body ?? {}), { status: next.status ?? 200 });
        });
        return { impl, urls };
    };
    const refundLookup = (extra: Record<string, unknown> = {}) => ({
        providerPaymentId: 'O1', providerRefundId: null, reference: 'PAY-1', idempotencyKey: 'refund:9', amount: 100, currency: 'USD',
        full: false, reason: null, requestedAt: new Date(), ...extra,
    });

    it('unknown is left only by the reconciliation: to any state but a refund; it is not final', () => {
        expect(transitions.unknown).toEqual(['pending', 'requires_action', 'succeeded', 'failed', 'canceled']);
        expect(can('pending', 'unknown')).toBe(true);
        expect(can('requires_action', 'unknown')).toBe(true);
        expect(can('succeeded', 'unknown')).toBe(false);
        expect(can('unknown', 'refunded')).toBe(false);
        expect(can('unknown', 'unknown')).toBe(false);
    });

    it('only a clear refusal is not ambiguous; a timeout, a network error, a 5xx or a bug are', async () => {
        expect(isAmbiguousProviderError(new PaymentError('provider_error', 'declined'))).toBe(false);
        expect(isAmbiguousProviderError(new PaymentError('invalid_request', 'x'))).toBe(false);
        expect(isAmbiguousProviderError(new PaymentError('provider_unavailable', 'timeout'))).toBe(true);
        expect(isAmbiguousProviderError(new TypeError('cannot read x of undefined'))).toBe(true);
        const answer = (status: number, text: string) => jest.fn(async () => new Response(text, { status }));
        const code = async (status: number, text: string = '{}') =>
            (await errorOf(callProvider('https://p.example.com/x', { timeoutMs: 100, provider: 'P' }, answer(status, text) as any))).code;
        expect(await code(402)).toBe('provider_error');
        expect(await code(404)).toBe('provider_error');
        expect(await code(408)).toBe('provider_unavailable');
        expect(await code(500)).toBe('provider_unavailable');
        expect(await code(503)).toBe('provider_unavailable');
        expect(await code(200, '<html>')).toBe('provider_unavailable');
        const refused = jest.fn(async () => { throw new Error('ECONNRESET'); });
        expect((await errorOf(callProvider('https://p.example.com/', { timeoutMs: 100, provider: 'P' }, refused as any))).code).toBe('provider_unavailable');
    });

    it('FakeProvider: a timeout that did it, a request that never arrived, and both found (or not) by the idempotency key', async () => {
        FakeProvider.resetStates();
        const provider = new FakeProvider({ ENABLED: true }, { timeoutMs: 1 });
        expect((await errorOf(provider.createPayment(input({ paymentMethodToken: FAKE_TOKENS.TIMEOUT, idempotencyKey: 'payment:1' })))).code).toBe('provider_unavailable');
        expect((await errorOf(provider.createPayment(input({ paymentMethodToken: FAKE_TOKENS.UNREACHABLE, idempotencyKey: 'payment:2' })))).code).toBe('provider_unavailable');
        const lookup = { providerPaymentId: null, reference: 'PAY-1', idempotencyKey: 'payment:1', amount: 700, currency: 'USD', flow: 'direct' as const };
        const found = await provider.findPayment(lookup);
        expect(found).toEqual({ found: true, providerPaymentId: expect.stringMatching(/^fake_pay_/), status: 'succeeded' });
        expect(await provider.findPayment({ ...lookup, idempotencyKey: 'payment:2' })).toEqual({ found: false });
        expect(await provider.findPayment({ ...lookup, providerPaymentId: (found as any).providerPaymentId, idempotencyKey: 'x' })).toEqual(found);
        expect(await provider.findPayment({ ...lookup, providerPaymentId: 'fake_pay_nobody' })).toEqual({ found: false });

        const refund = { providerPaymentId: 'fake_pay_1', amount: 100, currency: 'USD', full: false, idempotencyKey: 'refund:1', reference: 'PAY-1' };
        expect((await errorOf(provider.refund({ ...refund, reason: FAKE_REFUND_REASONS.TIMEOUT }))).code).toBe('provider_unavailable');
        expect((await errorOf(provider.refund({ ...refund, idempotencyKey: 'refund:2', reason: FAKE_REFUND_REASONS.UNREACHABLE }))).code).toBe('provider_unavailable');
        expect(await provider.findRefund(refundLookup({ idempotencyKey: 'refund:1' }) as any)).toEqual({ found: true, providerRefundId: expect.stringMatching(/^fake_re_/), status: 'succeeded' });
        expect(await provider.findRefund(refundLookup({ idempotencyKey: 'refund:2' }) as any)).toEqual({ found: false });
        // A saved method that times out on a renewal
        await errorOf(provider.chargeRecurring({ ...input({ idempotencyKey: 'payment:3' }), paymentMethodRef: FAKE_TOKENS.TIMEOUT }));
        expect((await provider.findPayment({ ...lookup, idempotencyKey: 'payment:3' })).found).toBe(true);
    });

    it('ManualProvider is never unknown: a manual payment waits for an admin, a manual refund is done', async () => {
        const manual = new ManualProvider({ ENABLED: true, METHODS: {} }, { timeoutMs: 1 });
        expect(await manual.findPayment({ providerPaymentId: null, reference: 'PAY-1', idempotencyKey: 'payment:1', amount: 1, currency: 'USD', flow: 'manual' }))
            .toEqual({ found: true, providerPaymentId: null, status: 'pending' });
        expect(await manual.findRefund(refundLookup() as any)).toEqual({ found: true, providerRefundId: null, status: 'succeeded' });
    });

    it('PayPal: an order without its id cannot have been paid; a refund is read by its id or sent again with the same PayPal-Request-Id', async () => {
        const token = { body: { access_token: 'A', expires_in: 3600 } };
        const fetch = fetchOf([token, { body: { id: 'O1', status: 'COMPLETED', purchase_units: [{ payments: { captures: [{ id: 'C1', status: 'COMPLETED', amount: { value: '7.00', currency_code: 'USD' } }] } }] } },
            { body: { id: 'R1', status: 'COMPLETED' } },
            { body: { id: 'O1', purchase_units: [{ payments: { captures: [{ id: 'C1' }] } }] } }, { body: { id: 'R2', status: 'PENDING' } }]);
        const paypal = new PayPalProvider({ ENABLED: true, CLIENT_ID: 'id', CLIENT_SECRET: 'secret' }, { timeoutMs: 100, fetchImpl: fetch.impl as any });
        const lookup = { providerPaymentId: null, reference: 'PAY-1', idempotencyKey: 'payment:1', amount: 700, currency: 'USD', flow: 'redirect' as const };
        expect(await paypal.findPayment(lookup)).toEqual({ found: false });
        expect(await paypal.findPayment({ ...lookup, providerPaymentId: 'O1' })).toEqual(expect.objectContaining({ found: true, providerPaymentId: 'O1', status: 'succeeded', amount: 700 }));
        expect(await paypal.findRefund(refundLookup({ providerRefundId: 'R1' }) as any)).toEqual({ found: true, providerRefundId: 'R1', status: 'succeeded' });
        expect(fetch.urls[2]).toContain('/v2/payments/refunds/R1');
        expect(await paypal.findRefund(refundLookup() as any)).toEqual({ found: true, providerRefundId: 'R2', status: 'pending' });
        expect(fetch.urls[4]).toContain('/v2/payments/captures/C1/refund');
        const old = await errorOf(paypal.findRefund(refundLookup({ requestedAt: new Date(Date.now() - 41 * 86_400_000) }) as any));
        expect(old.message).toContain('45 days');
    });

    it('Tilopay: a payment is found by its order number; a refund cannot be asked about (it stays unknown)', async () => {
        const fetch = fetchOf([{ body: { access_token: 'T', expires_in: 3600 } }, { body: { response: [] } },
            { body: { response: [{ code: '1', amount: '7.00', currency: 'USD' }] } }, { body: { response: [{ code: '1', amount: '7.00', currency: 'USD' }] } }]);
        const tilopay = new TilopayProvider({ ENABLED: true, API_USER: 'u', API_PASSWORD: 'p', API_KEY: 'k' }, { timeoutMs: 100, fetchImpl: fetch.impl as any });
        const lookup = { providerPaymentId: null, reference: 'PAY-1', idempotencyKey: 'payment:1', amount: 700, currency: 'USD', flow: 'redirect' as const };
        expect(await tilopay.findPayment(lookup)).toEqual({ found: false });
        expect(await tilopay.findPayment(lookup)).toEqual({ found: true, providerPaymentId: 'PAY-1', status: 'succeeded', amount: 700, currency: 'USD' });
        expect((await errorOf(tilopay.findRefund(refundLookup() as any))).message).toContain('Tilopay panel');
    });
});

describe('FakeCheckout: the address, the token of the buttons and the events', () => {
    const SECRET = 'dev-only-fake-secret-for-tests';
    const payment = { providerPaymentId: 'fake_pay_abc', reference: 'PAY-1', amount: 700, currency: 'USD' };

    it('uses CHECKOUT_URL when it is set, and the routes of the backend when it is empty', () => {
        expect(fakeCheckoutUrl({}, 'http://localhost:3000/')).toBe('http://localhost:3000/payments/fake/checkout');
        expect(fakeCheckoutUrl({ CHECKOUT_URL: '' }, 'https://api.example.com')).toBe('https://api.example.com/payments/fake/checkout');
        expect(fakeCheckoutUrl({ CHECKOUT_URL: '  ' }, 'https://api.example.com//')).toBe('https://api.example.com/payments/fake/checkout');
        expect(fakeCheckoutUrl({ CHECKOUT_URL: 'https://checkout.fake.invalid/pay/' }, 'https://api.example.com')).toBe('https://checkout.fake.invalid/pay');
    });

    it('the token belongs to one payment and one secret', () => {
        const token = checkoutToken(SECRET, 'fake_pay_abc');
        expect(token).toMatch(/^[0-9a-f]{64}$/);
        expect(checkoutTokenMatches(SECRET, 'fake_pay_abc', token)).toBe(true);
        expect(checkoutTokenMatches(SECRET, 'fake_pay_other', token)).toBe(false);
        expect(checkoutTokenMatches('another secret', 'fake_pay_abc', token)).toBe(false);
        for (const bad of [undefined, null, '', 'abc', 5, token.slice(1), `${token}0`]) expect(checkoutTokenMatches(SECRET, 'fake_pay_abc', bad)).toBe(false);
    });

    it('each button sends the event of its result (one event id per payment; cancel sends nothing)', () => {
        const save = checkoutEvent('pay_save', payment)!;
        expect(save).toEqual({ id: 'fake-checkout:fake_pay_abc', type: 'payment.succeeded', data: expect.objectContaining({
            payment_id: 'fake_pay_abc', reference: 'PAY-1', amount: 700, currency: 'USD', payment_method_ref: FAKE_TOKENS.SUCCESS, card_brand: 'visa', card_last4: '4242' }) });
        const once = checkoutEvent('pay_once', payment)!;
        expect(once.type).toBe('payment.succeeded');
        expect(once.data).not.toHaveProperty('payment_method_ref');
        expect(checkoutEvent('approve', payment)!.data).toHaveProperty('payment_method_ref', FAKE_TOKENS.SUCCESS);
        expect(checkoutEvent('decline', payment)).toMatchObject({ type: 'payment.failed', data: { reason: 'card_declined' } });
        expect(checkoutEvent('fail', payment)).toMatchObject({ type: 'payment.failed', data: { reason: 'authentication_failed' } });
        expect(checkoutEvent('cancel', payment)).toBeNull();
        expect(['pay_save', 'pay_once', 'approve', 'decline', 'fail', 'cancel'].map(result => outcomeOf(result as any)))
            .toEqual(['succeeded', 'succeeded', 'succeeded', 'failed', 'failed', 'canceled']);
    });

    it('a payment that is not waiting is not payable twice: the page has no buttons', () => {
        expect(payableStatus('checkout')).toBe('pending');
        expect(payableStatus('embedded')).toBe('pending');
        expect(payableStatus('3ds')).toBe('requires_action');
        const data = { ...payment, planName: 'Pro <b>', credits: null, language: 'en' as const };
        const open = checkoutPage('checkout', data, 'tok');
        expect(open).toContain('This is a test page: no money moves');
        expect(open).toContain('$7.00');
        expect(open).toContain('PAY-1');
        expect(open).toContain('Pro &lt;b&gt;');
        expect((open.match(/<button /g) ?? []).length).toBe(CHECKOUT_RESULTS.checkout.length);
        for (const label of ['Pay and save the card', 'Pay once, without saving the card', 'Decline the card', 'Cancel and go back']) expect(open).toContain(`>${label}</button>`);
        expect(checkoutPage('3ds', data, 'tok')).toContain('>Approve</button>');
        const closed = closedPage(data, 'succeeded');
        expect(closed).not.toContain('<button');
        expect(closed).not.toContain('<form');
        expect(closed).toContain('Its status: paid.');
        // The person who pays reads it in their language, a pack says its credits, and never a word in English
        const pack = checkoutPage('checkout', { ...payment, planName: null, credits: 1000, language: 'es' }, 'tok');
        expect(pack).toContain('<html lang="es">');
        expect(pack).toContain('no se mueve dinero ni se cobra ninguna tarjeta');
        expect(pack).toContain('>Pagar y guardar la tarjeta</button>');
        expect(pack).toContain('créditos</dd>');
        for (const language of ['es', 'pt-BR', 'ja', 'zh-CN'] as const)
            expect(closedPage({ ...data, language }, 'succeeded')).not.toContain('already');
    });

    it('the message to the page that opened the iframe goes only to its origin, never to *', () => {
        const page = sentPage({ ...payment, planName: null, credits: null, language: 'en' }, 'pay_once', 'http://localhost:4200', 'n0nce');
        expect(page).toContain('nonce="n0nce"');
        expect(page).toContain('"tenshi:fake-payment"');
        expect(page).toContain('"http://localhost:4200"');
        expect(page).not.toContain('"*"');
        expect(sentPage({ ...payment, planName: null, credits: null, language: 'en' }, 'pay_once', null, 'n0nce')).not.toContain('<script');
    });
});
