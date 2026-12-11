import { PayPalProvider } from '@TenshiJS/payments/providers/PayPalProvider';
import { PaymentError } from '@TenshiJS/payments/PaymentErrors';
import { CreatePaymentInput } from '@TenshiJS/payments/PaymentTypes';

/*
    The PayPal adapter (Orders v2) against a fetch double: the OAuth token (client credentials, kept
    until it expires), the order and its approval link, the capture, the refund of the capture, and the
    webhooks verified by PayPal's own API (verify-webhook-signature).
*/

const CLIENT_ID = 'paypal-client-fake';
const CLIENT_SECRET = 'paypal-secret-fake';
const SANDBOX = 'https://api-m.sandbox.paypal.com';

interface Call { url: string; method: string; headers: Record<string, string>; body: string | undefined }

function fetchDouble(answers: Array<{ status?: number; body?: unknown; text?: string } | Error>) {
    const calls: Call[] = [];
    const impl = jest.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: String(init?.method), headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body as string | undefined });
        const next = answers.shift();
        if (next === undefined) throw new Error('unexpected call');
        if (next instanceof Error) throw next;
        return new Response(next.text ?? JSON.stringify(next.body ?? {}), { status: next.status ?? 200 });
    });
    return { impl, calls };
}

const TOKEN = { body: { access_token: 'A21-token', token_type: 'Bearer', expires_in: 32400 } };

function provider(answers: Array<{ status?: number; body?: unknown; text?: string } | Error> = [], settings: Record<string, unknown> = {}, clock = { now: 1_000_000 }) {
    const fetch = fetchDouble(answers);
    const paypal = new PayPalProvider({ ENABLED: true, MODE: 'sandbox', CLIENT_ID, CLIENT_SECRET, WEBHOOK_ID: 'WH-1', BRAND_NAME: 'Tenshi', ...settings },
        { timeoutMs: 5000, fetchImpl: fetch.impl as any, now: () => clock.now });
    return { paypal, calls: fetch.calls };
}

function input(extra: Partial<CreatePaymentInput> = {}): CreatePaymentInput {
    return {
        paymentId: 7, reference: 'PAY-PAYPAL01', amount: 700, currency: 'USD', flow: 'redirect', description: 'Pro plan',
        customer: { id: 'u1', email: 'ana@example.com' }, returnUrl: 'https://front.example.com/return', cancelUrl: 'https://front.example.com/cancel',
        idempotencyKey: 'idem-pp-1', ...extra,
    };
}

const json = (call: Call) => JSON.parse(call.body ?? '{}');

async function errorOf(promise: Promise<unknown>): Promise<PaymentError> {
    const error = await promise.then(() => null, (failure) => failure);
    expect(error).toBeInstanceOf(PaymentError);
    return error;
}

const order = (status: string, capture: Record<string, unknown> | null = { id: 'CAP-1', status: 'COMPLETED', amount: { value: '7.00', currency_code: 'USD' } }) => ({
    body: { id: 'ORDER-1', status, purchase_units: [{ amount: { value: '7.00', currency_code: 'USD' }, payments: capture ? { captures: [capture] } : undefined }] },
});

describe('PayPalProvider: token, order and approval link', () => {
    it('declares only the redirect flow, refunds and webhooks verified by PayPal', () => {
        expect(provider().paypal.capabilities()).toEqual({
            flows: ['redirect'], refunds: true, partialRefunds: true, subscriptions: false, recurringCharges: false, setupPaymentMethod: false, webhooks: 'verified_by_api',
        });
    });

    it('gets a token with the client credentials, then creates the order with the price of the server', async () => {
        const { paypal, calls } = provider([TOKEN, { body: { id: 'ORDER-1', status: 'PAYER_ACTION_REQUIRED', links: [
            { rel: 'self', href: `${SANDBOX}/v2/checkout/orders/ORDER-1` }, { rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER-1' },
        ] } }]);
        expect(await paypal.createPayment(input())).toEqual({
            providerPaymentId: 'ORDER-1', status: 'pending', nextAction: { type: 'redirect', url: 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER-1', provider: 'paypal', order_id: 'ORDER-1', subscription_id: null },
        });

        expect(calls[0].url).toBe(`${SANDBOX}/v1/oauth2/token`);
        expect(calls[0].headers.Authorization).toBe(`Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`);
        expect(calls[0].body).toBe('grant_type=client_credentials');

        expect(calls[1].url).toBe(`${SANDBOX}/v2/checkout/orders`);
        expect(calls[1].headers.Authorization).toBe('Bearer A21-token');
        expect(calls[1].headers['PayPal-Request-Id']).toBe('idem-pp-1');
        expect(json(calls[1])).toEqual({
            intent: 'CAPTURE',
            purchase_units: [{ reference_id: 'PAY-PAYPAL01', custom_id: 'PAY-PAYPAL01', invoice_id: 'PAY-PAYPAL01', description: 'Pro plan',
                               amount: { currency_code: 'USD', value: '7.00' } }],
            payment_source: { paypal: { experience_context: {
                return_url: 'https://front.example.com/return', cancel_url: 'https://front.example.com/cancel', brand_name: 'Tenshi',
                user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING',
            } } },
        });
    });

    it('keeps the token until a minute before it expires', async () => {
        const clock = { now: 1_000_000 };
        const { paypal, calls } = provider([{ body: { access_token: 'T1', expires_in: 120 } }, order('APPROVED'), order('APPROVED'),
            { body: { access_token: 'T2' } }, order('APPROVED')], {}, clock);
        await paypal.retrievePayment('ORDER-1');
        clock.now += 59_000;
        await paypal.retrievePayment('ORDER-1');
        clock.now += 2_000;
        await paypal.retrievePayment('ORDER-1');
        expect(calls.map(call => call.url.replace(SANDBOX, ''))).toEqual([
            '/v1/oauth2/token', '/v2/checkout/orders/ORDER-1', '/v2/checkout/orders/ORDER-1', '/v1/oauth2/token', '/v2/checkout/orders/ORDER-1',
        ]);
        expect(calls[4].headers.Authorization).toBe('Bearer T2');
    });

    it('picks the live host with MODE live, or API_URL; accepts the "approve" link; brand name is optional', async () => {
        const live = provider([TOKEN, { body: { id: 'O2', links: [{ rel: 'approve', href: 'https://www.paypal.com/checkoutnow?token=O2' }] } }], { MODE: 'live', BRAND_NAME: '' });
        expect((await live.paypal.createPayment(input())).nextAction).toEqual({ type: 'redirect', url: 'https://www.paypal.com/checkoutnow?token=O2', provider: 'paypal', order_id: 'O2', subscription_id: null });
        expect(live.calls[0].url).toBe('https://api-m.paypal.com/v1/oauth2/token');
        expect(json(live.calls[1]).payment_source.paypal.experience_context.brand_name).toBeUndefined();

        const custom = provider([TOKEN, order('CREATED')], { API_URL: 'https://paypal.test/' });
        await custom.paypal.retrievePayment('ORDER-1');
        expect(custom.calls[0].url).toBe('https://paypal.test/v1/oauth2/token');
    });

    it('refuses other flows, an order without approval link and a token answer without token', async () => {
        expect((await errorOf(provider().paypal.createPayment(input({ flow: 'direct' })))).code).toBe('flow_not_supported');
        expect((await errorOf(provider([TOKEN, { body: { id: 'O3', links: [{ rel: 'self', href: 'x' }] } }]).paypal.createPayment(input()))).code).toBe('provider_error');
        expect((await errorOf(provider([TOKEN, { body: { id: 'O4' } }]).paypal.createPayment(input()))).code).toBe('provider_error');
        const noToken = await errorOf(provider([{ body: {} }]).paypal.createPayment(input()));
        expect(noToken.message).toContain('no access token');
        expect(noToken.message).not.toContain(CLIENT_SECRET);
    });

    it('a refused token request never shows the client secret', async () => {
        const error = await errorOf(provider([{ status: 401, body: { error: 'invalid_client', error_description: 'Client Authentication failed' } }]).paypal.createPayment(input()));
        expect(error.message).toContain('401');
        expect(error.message).toContain('invalid_client');
        expect(error.message).not.toContain(CLIENT_SECRET);
        expect(error.message).not.toContain(CLIENT_ID);
    });
});

describe('PayPalProvider: read, capture, refund', () => {
    it('reads the state of an order', async () => {
        const { paypal } = provider([TOKEN, order('COMPLETED'),
            order('COMPLETED', { id: 'CAP-2', status: 'DECLINED', amount: { value: 'x', currency_code: 'USD' } }),
            order('COMPLETED', { id: 'CAP-3', status: 'PENDING' }), order('COMPLETED', null), order('APPROVED', null), order('VOIDED', null),
            { body: { id: 'ORDER-1', status: 'COMPLETED' } }]);
        expect(await paypal.retrievePayment('ORDER-1')).toEqual({ status: 'succeeded', amount: 700, currency: 'USD' });
        expect(await paypal.retrievePayment('ORDER-1')).toEqual({ status: 'failed', failureReason: 'capture_declined', amount: null, currency: 'USD' });
        expect((await paypal.retrievePayment('ORDER-1')).status).toBe('pending');
        expect((await paypal.retrievePayment('ORDER-1')).status).toBe('succeeded');
        expect((await paypal.retrievePayment('ORDER-1')).status).toBe('pending');
        expect((await paypal.retrievePayment('ORDER-1')).status).toBe('canceled');
        expect(await paypal.retrievePayment('ORDER-1')).toEqual({ status: 'succeeded', amount: null, currency: null });
    });

    it('confirm captures the approved order once (PayPal-Request-Id)', async () => {
        const { paypal, calls } = provider([TOKEN, order('COMPLETED')]);
        expect(await paypal.confirmPayment('ORDER-1')).toEqual({ status: 'succeeded', amount: 700, currency: 'USD' });
        expect(calls[1]).toMatchObject({ method: 'POST', url: `${SANDBOX}/v2/checkout/orders/ORDER-1/capture` });
        expect(calls[1].headers['PayPal-Request-Id']).toBe('capture-ORDER-1');
        expect(calls[1].body).toBe('{}');
    });

    it('a capture refused because it was already captured answers the state of the order', async () => {
        const { paypal } = provider([TOKEN, { status: 422, body: { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] } }, order('COMPLETED')]);
        expect((await paypal.confirmPayment('ORDER-1')).status).toBe('succeeded');
    });

    it('a capture refused while the order still waits throws the error of the capture', async () => {
        const waiting = provider([TOKEN, { status: 422, body: { name: 'UNPROCESSABLE_ENTITY' } }, order('APPROVED', null)]);
        const error = await errorOf(waiting.paypal.confirmPayment('ORDER-1'));
        expect(error.message).toContain('422');
        const unreadable = provider([TOKEN, { status: 500, body: {} }, { status: 500, body: {} }]);
        expect((await errorOf(unreadable.paypal.confirmPayment('ORDER-1'))).message).toContain('500');
    });

    it('cancel calls nobody (orders that are not captured expire)', async () => {
        const { paypal, calls } = provider();
        await paypal.cancelPayment();
        expect(calls).toHaveLength(0);
    });

    const refundInput = (extra: Record<string, unknown> = {}) => ({
        providerPaymentId: 'ORDER-1', amount: 250, currency: 'USD', full: false, reason: 'customer asked', idempotencyKey: 'refund-pp-1', reference: 'PAY-PAYPAL01', ...extra,
    });

    it('refunds the capture of the order, in part or in full', async () => {
        const { paypal, calls } = provider([TOKEN, order('COMPLETED'), { status: 201, body: { id: 'REF-1', status: 'COMPLETED' } },
            order('COMPLETED'), { status: 201, body: { id: 'REF-2', status: 'PENDING' } }]);
        expect(await paypal.refund(refundInput())).toEqual({ providerRefundId: 'REF-1', status: 'succeeded' });
        expect(calls[1]).toMatchObject({ method: 'GET', url: `${SANDBOX}/v2/checkout/orders/ORDER-1` });
        expect(calls[2].url).toBe(`${SANDBOX}/v2/payments/captures/CAP-1/refund`);
        expect(calls[2].headers['PayPal-Request-Id']).toBe('refund-pp-1');
        expect(json(calls[2])).toEqual({ amount: { value: '2.50', currency_code: 'USD' }, note_to_payer: 'customer asked' });

        expect(await paypal.refund(refundInput({ full: true, reason: null }))).toEqual({ providerRefundId: 'REF-2', status: 'pending' });
        expect(json(calls[4])).toEqual({});
    });

    it('a failed refund is failed; an order without capture cannot be refunded', async () => {
        const { paypal } = provider([TOKEN, order('COMPLETED'), { body: { id: 'REF-3', status: 'FAILED' } }, order('COMPLETED'), { body: { status: 'CANCELLED' } }, order('APPROVED', null)]);
        expect(await paypal.refund(refundInput())).toEqual({ providerRefundId: 'REF-3', status: 'failed', failureReason: 'refund_failed' });
        expect(await paypal.refund(refundInput())).toEqual({ providerRefundId: null, status: 'failed', failureReason: 'refund_cancelled' });
        expect((await errorOf(paypal.refund(refundInput()))).code).toBe('refund_not_supported');
    });
});

describe('PayPalProvider: webhooks verified by PayPal', () => {
    const signatureHeaders = {
        'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1',
        'paypal-transmission-id': 'T-1', 'paypal-transmission-sig': 'c2lnbmF0dXJl', 'paypal-transmission-time': '2026-11-24T10:00:00Z',
    };
    const request = (event: Record<string, unknown>, headers: Record<string, string | string[]> = signatureHeaders) =>
        ({ rawBody: Buffer.from(JSON.stringify(event)), headers });

    it('asks PayPal to verify the signature with the webhook id and the event', async () => {
        const event = { id: 'WH-EVT-1', event_type: 'CHECKOUT.ORDER.APPROVED', resource: { id: 'ORDER-1', purchase_units: [{ reference_id: 'PAY-PAYPAL01' }] } };
        const { paypal, calls } = provider([TOKEN, { body: { verification_status: 'SUCCESS' } }]);
        expect(await paypal.parseWebhook(request(event, { ...signatureHeaders, 'paypal-transmission-id': ['T-1', 'T-2'] }))).toEqual([{
            eventId: 'WH-EVT-1', type: 'CHECKOUT.ORDER.APPROVED', kind: 'payment', status: 'pending', needsConfirmation: true,
            providerPaymentId: 'ORDER-1', reference: 'PAY-PAYPAL01',
        }]);
        expect(calls[1].url).toBe(`${SANDBOX}/v1/notifications/verify-webhook-signature`);
        expect(json(calls[1])).toEqual({
            auth_algo: 'SHA256withRSA', cert_url: signatureHeaders['paypal-cert-url'], transmission_id: 'T-1', transmission_sig: 'c2lnbmF0dXJl',
            transmission_time: '2026-11-24T10:00:00Z', webhook_id: 'WH-1', webhook_event: event,
        });
    });

    it('posts the webhook_event back byte for byte (PayPal requires it exactly as received)', async () => {
        const raw = '{ "id" : "WH-EVT-9",\n  "event_type":"PAYMENT.CAPTURE.COMPLETED", "resource": {"amount": {"value":"7.10","currency_code":"USD"}, "big": 1.0E+2, "text": "\\u00e9\\/x"} }';
        const { paypal, calls } = provider([TOKEN, { body: { verification_status: 'SUCCESS' } }]);
        await paypal.parseWebhook({ rawBody: Buffer.from(raw), headers: {
            'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api.paypal.com/v1/notifications/certs/CERT-1',
            'paypal-transmission-id': 'T-9', 'paypal-transmission-sig': 'c2ln', 'paypal-transmission-time': '2026-11-30T10:00:00Z',
        } });
        // The text of the event is inside the body untouched (no JSON.stringify of the parsed object)
        expect(calls[1].body).toContain(`"webhook_event":${raw}}`);
        expect(JSON.parse(calls[1].body as string).transmission_id).toBe('T-9');
    });

    it('refuses a webhook PayPal does not verify, and one without its headers (without asking)', async () => {
        const event = { id: 'WH-EVT-2', event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: {} };
        const failed = provider([TOKEN, { body: { verification_status: 'FAILURE' } }]);
        expect((await errorOf(failed.paypal.parseWebhook(request(event)))).code).toBe('invalid_signature');
        const missing = provider();
        const { 'paypal-transmission-sig': _ignored, ...withoutSignature } = signatureHeaders;
        expect((await errorOf(missing.paypal.parseWebhook(request(event, withoutSignature)))).code).toBe('invalid_signature');
        expect(missing.calls).toHaveLength(0);
        // Not JSON: refused before asking PayPal
        expect((await errorOf(missing.paypal.parseWebhook({ rawBody: Buffer.from('nope'), headers: signatureHeaders }))).code).toBe('invalid_request');
        expect(missing.calls).toHaveLength(0);
    });

    it('maps the capture and refund events', async () => {
        const verified = (count: number) => [TOKEN, ...Array.from({ length: count }, () => ({ body: { verification_status: 'SUCCESS' } }))];
        const { paypal } = provider(verified(8));
        const capture = (type: string, resource: Record<string, unknown> = {}) => request({ id: `E-${type}`, event_type: type, resource: {
            id: 'CAP-1', custom_id: 'PAY-PAYPAL01', amount: { value: '7.00', currency_code: 'USD' }, supplementary_data: { related_ids: { order_id: 'ORDER-1' } }, ...resource,
        } });
        expect((await paypal.parseWebhook(capture('PAYMENT.CAPTURE.COMPLETED')))[0]).toEqual({
            eventId: 'E-PAYMENT.CAPTURE.COMPLETED', type: 'PAYMENT.CAPTURE.COMPLETED', kind: 'payment', status: 'succeeded', providerPaymentId: 'ORDER-1',
            reference: 'PAY-PAYPAL01', amount: 700, currency: 'USD', failureReason: null,
        });
        expect((await paypal.parseWebhook(capture('PAYMENT.CAPTURE.DENIED')))[0]).toMatchObject({ status: 'failed', failureReason: 'capture_denied' });
        expect((await paypal.parseWebhook(capture('PAYMENT.CAPTURE.DECLINED', { custom_id: undefined, invoice_id: 'PAY-INV', supplementary_data: undefined, amount: undefined })))[0])
            .toMatchObject({ status: 'failed', reference: 'PAY-INV', providerPaymentId: null, amount: null, currency: null });
        expect((await paypal.parseWebhook(capture('PAYMENT.CAPTURE.PENDING')))[0].status).toBe('pending');
        expect((await paypal.parseWebhook(capture('PAYMENT.CAPTURE.REFUNDED', { id: 'REF-9', amount: { value: '2.50', currency_code: 'USD' } })))[0])
            .toEqual({ eventId: 'E-PAYMENT.CAPTURE.REFUNDED', type: 'PAYMENT.CAPTURE.REFUNDED', kind: 'refund', reference: 'PAY-PAYPAL01',
                       refundAmount: 250, currency: 'USD', providerRefundId: 'REF-9' });
        // The second refund of the same capture: what counts is the total refunded to date, never only this one
        expect((await paypal.parseWebhook(capture('PAYMENT.CAPTURE.REFUNDED', { id: 'REF-10', amount: { value: '1.50', currency_code: 'USD' },
            seller_payable_breakdown: { total_refunded_amount: { value: '4.00', currency_code: 'USD' } } })))[0]).toMatchObject({ refundAmount: 400, currency: 'USD', providerRefundId: 'REF-10' });
        expect((await paypal.parseWebhook(capture('PAYMENT.CAPTURE.REFUNDED', { id: undefined, custom_id: undefined, amount: undefined })))[0])
            .toMatchObject({ reference: null, refundAmount: null, currency: null, providerRefundId: null });
        expect((await paypal.parseWebhook(capture('BILLING.PLAN.CREATED')))[0].kind).toBe('ignored');
    });

    it('an approved order without its id or purchase units still asks for confirmation; an event without id is refused', async () => {
        const { paypal } = provider([TOKEN, { body: { verification_status: 'SUCCESS' } }, { body: { verification_status: 'SUCCESS' } }, { body: { verification_status: 'SUCCESS' } }]);
        expect((await paypal.parseWebhook(request({ id: 'E-A', event_type: 'CHECKOUT.ORDER.APPROVED', resource: { purchase_units: [{ custom_id: 'PAY-C' }] } })))[0])
            .toMatchObject({ providerPaymentId: null, reference: 'PAY-C', needsConfirmation: true });
        expect((await paypal.parseWebhook(request({ id: 'E-B', event_type: 'CHECKOUT.ORDER.APPROVED' })))[0])
            .toMatchObject({ providerPaymentId: null, reference: null });
        expect((await errorOf(paypal.parseWebhook(request({ event_type: 'CHECKOUT.ORDER.APPROVED' })))).code).toBe('invalid_request');
    });
});

describe('PayPalProvider: RENEWAL manual or automatic', () => {
    const PLAN = { planCode: 'pro', interval: 'month' as const, providerPriceId: 'P-PLAN-1' };
    const SUBSCRIPTION = { body: { id: 'I-SUB-1', status: 'APPROVAL_PENDING', links: [{ rel: 'approve', href: 'https://www.sandbox.paypal.com/webapps/billing/subscriptions?ba_token=BA-1' }] } };
    const ORDER = { body: { id: 'ORDER-9', links: [{ rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER-9' }] } };

    it('manual (the default and any other text) buys a recurring price with one order, keeps the renewal for the customer to pay and holds no trial card', async () => {
        for (const settings of [{}, { RENEWAL: 'manual' }, { RENEWAL: 'weekly' }]) {
            const { paypal, calls } = provider([TOKEN, ORDER], settings);
            // A trial card would be held by a PayPal subscription that charges by itself when the trial ends
            expect(paypal.capabilities()).toMatchObject({ subscriptions: false, recurringCharges: false, setupPaymentMethod: false });
            expect(await paypal.createPayment(input({ recurring: { interval: 'month' }, subscription: PLAN }))).toMatchObject({ providerPaymentId: 'ORDER-9', status: 'pending' });
            expect(calls[1].url).toBe(`${SANDBOX}/v2/checkout/orders`);
        }
    });

    it('automatic buys a recurring price with a PayPal subscription of the plan of the price (no trial), and a price without a plan id is refused', async () => {
        const { paypal, calls } = provider([TOKEN, { body: { id: 'P-PLAN-1', status: 'ACTIVE', billing_cycles: [{ tenure_type: 'REGULAR', sequence: 1, total_cycles: 0 }] } }, SUBSCRIPTION], { RENEWAL: 'automatic' });
        expect(paypal.capabilities()).toMatchObject({ subscriptions: true, recurringCharges: false, setupPaymentMethod: true });
        expect(await paypal.createPayment(input({ recurring: { interval: 'month' }, subscription: PLAN }))).toEqual({
            providerPaymentId: 'I-SUB-1', status: 'pending',
            nextAction: { type: 'redirect', url: 'https://www.sandbox.paypal.com/webapps/billing/subscriptions?ba_token=BA-1', provider: 'paypal', order_id: null, subscription_id: 'I-SUB-1' },
        });
        expect(calls[1].url).toBe(`${SANDBOX}/v1/billing/plans/P-PLAN-1`);
        expect(calls[2].url).toBe(`${SANDBOX}/v1/billing/subscriptions`);
        expect(json(calls[2])).toMatchObject({ plan_id: 'P-PLAN-1', custom_id: 'PAY-PAYPAL01' });
        // application_context is deprecated: the experience goes in subscriber.payment_source.paypal.experience_context
        expect(json(calls[2]).application_context).toBeUndefined();
        expect(json(calls[2]).subscriber.payment_source.paypal.experience_context).toMatchObject({ return_url: 'https://front.example.com/return', user_action: 'SUBSCRIBE_NOW' });
        const missing = provider([], { RENEWAL: 'automatic' });
        const error = await errorOf(missing.paypal.createPayment(input({ recurring: { interval: 'month' }, subscription: { ...PLAN, providerPriceId: null } })));
        expect(error.code).toBe('invalid_request');
        expect(error.message).toMatch(/PROVIDER_PRICE_IDS\.PAYPAL/);
        expect(missing.calls).toHaveLength(0);
        // A one-off price (no recurring) is still one order, even in automatic
        const once = provider([TOKEN, ORDER], { RENEWAL: 'automatic' });
        expect((await once.paypal.createPayment(input())).providerPaymentId).toBe('ORDER-9');
    });

    it('a charge of a PayPal subscription says it may be the one that opened the period; the failure and the cancel say what they are', async () => {
        const verified = [TOKEN, ...Array.from({ length: 3 }, () => ({ body: { verification_status: 'SUCCESS' } }))];
        const { paypal } = provider(verified, { RENEWAL: 'automatic' });
        const headers = {
            'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1',
            'paypal-transmission-id': 'T-1', 'paypal-transmission-sig': 'c2ln', 'paypal-transmission-time': '2026-12-06T10:00:00Z',
        };
        const event = (type: string, resource: Record<string, unknown>) => ({ rawBody: Buffer.from(JSON.stringify({ id: `E-${type}`, event_type: type, resource })), headers });
        expect((await paypal.parseWebhook(event('PAYMENT.SALE.COMPLETED', { billing_agreement_id: 'I-SUB-1', amount: { total: '7.00', currency: 'USD' } })))[0]).toMatchObject({
            kind: 'subscription_renewed', status: 'succeeded', mayBeOpeningCharge: true, providerSubscriptionId: 'I-SUB-1', amount: 700, currency: 'USD',
        });
        expect((await paypal.parseWebhook(event('BILLING.SUBSCRIPTION.PAYMENT.FAILED', { id: 'I-SUB-1' })))[0]).toMatchObject({ kind: 'subscription_failed', providerSubscriptionId: 'I-SUB-1' });
        expect((await paypal.parseWebhook(event('BILLING.SUBSCRIPTION.CANCELLED', { id: 'I-SUB-1' })))[0]).toMatchObject({ kind: 'subscription_canceled', providerSubscriptionId: 'I-SUB-1' });
    });

    it('2.1v, a subscription PayPal does not have is a cancel that worked; a renewal whose webhook never came is read from its transactions', async () => {
        const since = new Date('2026-12-09T00:00:00Z');
        const held = (status: string, extra: Record<string, unknown> = {}) => ({ body: { id: 'I-SUB-1', status, ...extra } });
        const sale = { id: 'SALE-1', status: 'COMPLETED', amount_with_breakdown: { gross_amount: { value: '7.00', currency_code: 'USD' } } };
        const { paypal, calls } = provider([
            TOKEN, { status: 404, body: { name: 'RESOURCE_NOT_FOUND' } },
            held('ACTIVE'), { body: { transactions: [{ id: 'SALE-0', status: 'DECLINED' }, sale] } },
            held('ACTIVE'), { body: {} },
            held('SUSPENDED', { billing_info: { failed_payments_count: 1 } }), { body: { transactions: [] } },
            held('CANCELLED'), { status: 404, body: { name: 'RESOURCE_NOT_FOUND' } },
        ], { RENEWAL: 'automatic' }, { now: Date.parse('2026-12-10T00:00:00Z') });
        await expect(paypal.cancelSubscription('I-SUB-1')).resolves.toBeUndefined();
        expect(await paypal.subscriptionNews('I-SUB-1', since)).toEqual([expect.objectContaining({
            kind: 'subscription_renewed', providerSubscriptionId: 'I-SUB-1', chargeId: 'SALE-1', amount: 700, currency: 'USD', mayBeOpeningCharge: true })]);
        expect(calls[3].url).toContain('/v1/billing/subscriptions/I-SUB-1/transactions?start_time=2026-12-09T00%3A00%3A00.000Z&end_time=2026-12-10T00%3A00%3A00.000Z');
        expect(await paypal.subscriptionNews('I-SUB-1', since)).toEqual([]);
        expect(await paypal.subscriptionNews('I-SUB-1', since)).toEqual([expect.objectContaining({ kind: 'subscription_failed' })]);
        const ended = [expect.objectContaining({ kind: 'subscription_canceled', providerSubscriptionId: 'I-SUB-1' })];
        expect(await paypal.subscriptionNews('I-SUB-1', since)).toEqual(ended);
        expect(await paypal.subscriptionNews('I-SUB-1', since)).toEqual(ended);
    });
});
