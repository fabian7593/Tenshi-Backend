import { createHmac } from 'crypto';
import { StripeProvider, STRIPE_API_VERSION } from '@TenshiJS/payments/providers/StripeProvider';
import { PaymentError } from '@TenshiJS/payments/PaymentErrors';
import { CreatePaymentInput } from '@TenshiJS/payments/PaymentTypes';

/*
    The Stripe adapter against a fetch double: the shape of every request (form fields, the secret key
    in the Authorization header, the Idempotency-Key), the mapping of the answers, and the official
    Stripe-Signature check with vectors computed here with crypto.
*/

const SECRET_KEY = 'sk_test_fake';
const WEBHOOK_SECRET = 'whsec_fake_for_tests';
const NOW_MS = 1_767_225_600_000;

interface Call { url: string; method: string; headers: Record<string, string>; body: string | undefined }

/** A fetch double that answers [answers] in order and records the calls. */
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

const form = (call: Call) => Object.fromEntries(new URLSearchParams(call.body ?? ''));

function provider(answers: Array<{ status?: number; body?: unknown; text?: string } | Error> = [], settings: Record<string, unknown> = {}) {
    const fetch = fetchDouble(answers);
    const stripe = new StripeProvider({ ENABLED: true, SECRET_KEY, WEBHOOK_SECRET, PUBLISHABLE_KEY: 'pk_test_fake', ...settings },
        { timeoutMs: 5000, fetchImpl: fetch.impl as any, now: () => NOW_MS });
    return { stripe, calls: fetch.calls };
}

function input(extra: Partial<CreatePaymentInput> = {}): CreatePaymentInput {
    return {
        paymentId: 42, reference: 'PAY-TEST0001', amount: 700, currency: 'USD', flow: 'direct', description: 'Pro plan',
        customer: { id: 'u1', email: 'ana@example.com' }, returnUrl: 'https://front.example.com/return?payment=PAY-TEST0001',
        cancelUrl: 'https://front.example.com/cancel', idempotencyKey: 'idem-1', paymentMethodToken: 'pm_card_visa', ...extra,
    };
}

/** A Stripe-Signature header computed the way Stripe documents it. */
function stripeSignature(body: string, secret: string = WEBHOOK_SECRET, timestamp: number = NOW_MS / 1000): string {
    const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
    return `t=${timestamp},v1=${signature}`;
}

function webhook(event: Record<string, unknown>, header?: string) {
    const body = JSON.stringify(event);
    return { rawBody: Buffer.from(body), headers: { 'stripe-signature': header ?? stripeSignature(body) } };
}

async function errorOf(promise: Promise<unknown>): Promise<PaymentError> {
    const error = await promise.then(() => null, (failure) => failure);
    expect(error).toBeInstanceOf(PaymentError);
    return error;
}

describe('StripeProvider: capabilities and the direct flow (PaymentIntents)', () => {
    it('declares direct, redirect and embedded, refunds, provider-managed subscriptions and signed webhooks', () => {
        expect(provider().stripe.capabilities()).toEqual({
            flows: ['direct', 'redirect', 'embedded'], refunds: true, partialRefunds: true, subscriptions: true, recurringCharges: false, setupPaymentMethod: true, webhooks: 'signed',
        });
    });

    it('confirms a PaymentIntent with the Stripe.js token, the secret key and the idempotency key', async () => {
        const { stripe, calls } = provider([{ body: { id: 'pi_1', status: 'succeeded' } }]);
        const result = await stripe.createPayment(input({ metadata: { plan: 'pro' } }));
        expect(result).toEqual({ providerPaymentId: 'pi_1', status: 'succeeded', nextAction: { type: 'none' } });

        expect(calls[0].url).toBe('https://api.stripe.com/v1/payment_intents');
        expect(calls[0].method).toBe('POST');
        expect(calls[0].headers.Authorization).toBe(`Bearer ${SECRET_KEY}`);
        expect(calls[0].headers['Idempotency-Key']).toBe('idem-1');
        expect(calls[0].headers['Content-Type']).toBe('application/x-www-form-urlencoded');
        expect(form(calls[0])).toEqual({
            amount: '700', currency: 'usd', payment_method: 'pm_card_visa', 'allowed_payment_method_types[0]': 'card', confirm: 'true', 'expand[0]': 'payment_method',
            return_url: 'https://front.example.com/return?payment=PAY-TEST0001', description: 'Pro plan',
            'metadata[tenshi_reference]': 'PAY-TEST0001', 'metadata[tenshi_payment_id]': '42', 'metadata[plan]': 'pro',
        });
    });

    it('pins the API version in Stripe-Version on every call (the default, or API_VERSION)', async () => {
        const pinned = provider([{ body: { id: 'pi_1', status: 'succeeded' } }]);
        await pinned.stripe.createPayment(input());
        expect(pinned.calls[0].headers['Stripe-Version']).toBe(STRIPE_API_VERSION);
        expect(STRIPE_API_VERSION).toBe('2026-11-18.endive');

        const custom = provider([{ body: { id: 'pi_1', status: 'succeeded' } }], { API_VERSION: '2026-03-25.dahlia' });
        await custom.stripe.createPayment(input());
        expect(custom.calls[0].headers['Stripe-Version']).toBe('2026-03-25.dahlia');
    });

    it('keeps the card-only field of the pinned version: payment_method_types before 2026-07-29, allowed_payment_method_types from it', async () => {
        const old = provider([{ body: { id: 'pi_1', status: 'succeeded' } }], { API_VERSION: '2026-03-25.dahlia' });
        await old.stripe.createPayment(input());
        expect(form(old.calls[0])).toEqual(expect.objectContaining({ 'payment_method_types[0]': 'card' }));
        expect(form(old.calls[0])).not.toHaveProperty('allowed_payment_method_types[0]');

        const current = provider([{ body: { id: 'pi_1', status: 'succeeded' } }]);
        await current.stripe.createPayment(input());
        expect(form(current.calls[0])).not.toHaveProperty('payment_method_types[0]');
    });

    it('3-D Secure: requires_action with the client secret (and the redirect url when Stripe gives one)', async () => {
        const { stripe } = provider([
            { body: { id: 'pi_2', status: 'requires_action', client_secret: 'pi_2_secret_x', next_action: { redirect_to_url: { url: 'https://hooks.stripe.com/3ds' } } } },
            { body: { id: 'pi_3', status: 'requires_source_action' } },
        ]);
        expect(await stripe.createPayment(input())).toEqual({
            providerPaymentId: 'pi_2', status: 'requires_action',
            nextAction: { type: 'authenticate', provider: 'stripe', client_secret: 'pi_2_secret_x', url: 'https://hooks.stripe.com/3ds' },
        });
        expect((await stripe.createPayment(input())).nextAction).toEqual({ type: 'authenticate', provider: 'stripe', client_secret: null, url: null });
    });

    it('a declined card is failed with the code of Stripe; other statuses wait', async () => {
        const { stripe } = provider([
            { body: { id: 'pi_4', status: 'requires_payment_method', last_payment_error: { code: 'card_declined' } } },
            { body: { id: 'pi_5', status: 'requires_payment_method' } },
            { body: { id: 'pi_6', status: 'processing' } },
            { body: { id: 'pi_7', status: 'something_new' } },
            { body: { id: 'pi_8', status: 'canceled' } },
        ]);
        expect(await stripe.createPayment(input())).toMatchObject({ status: 'failed', failureReason: 'card_declined' });
        expect(await stripe.createPayment(input())).toMatchObject({ status: 'failed', failureReason: 'payment_failed' });
        expect((await stripe.createPayment(input())).status).toBe('pending');
        expect((await stripe.createPayment(input())).status).toBe('pending');
        expect((await stripe.createPayment(input())).status).toBe('canceled');
    });

    it('refuses the direct flow without a token, and the manual flow, without calling Stripe', async () => {
        const { stripe, calls } = provider();
        expect((await errorOf(stripe.createPayment(input({ paymentMethodToken: '  ' })))).code).toBe('invalid_request');
        expect((await errorOf(stripe.createPayment(input({ paymentMethodToken: null })))).code).toBe('invalid_request');
        expect((await errorOf(stripe.createPayment(input({ flow: 'manual' })))).code).toBe('flow_not_supported');
        expect(calls).toHaveLength(0);
    });
});

describe('StripeProvider: embedded (Payment Element) and redirect (Checkout Sessions)', () => {
    it('embedded: an unconfirmed PaymentIntent whose client secret goes to the Payment Element', async () => {
        const { stripe, calls } = provider([{ body: { id: 'pi_9', status: 'requires_payment_method', client_secret: 'pi_9_secret' } }]);
        expect(await stripe.createPayment(input({ flow: 'embedded', paymentMethodToken: null }))).toEqual({
            providerPaymentId: 'pi_9', status: 'pending',
            nextAction: { type: 'embedded', provider: 'stripe', client_secret: 'pi_9_secret', publishable_key: 'pk_test_fake' },
        });
        const fields = form(calls[0]);
        expect(fields['automatic_payment_methods[enabled]']).toBe('true');
        expect(fields.confirm).toBeUndefined();
        expect(fields.payment_method).toBeUndefined();
    });

    it('embedded without a publishable key or client secret answers null for them', async () => {
        const { stripe } = provider([{ body: { id: 'pi_10' } }], { PUBLISHABLE_KEY: '' });
        expect((await stripe.createPayment(input({ flow: 'embedded' }))).nextAction)
            .toEqual({ type: 'embedded', provider: 'stripe', client_secret: null, publishable_key: null });
    });

    it('a trial setup: Checkout in subscription mode with the trial days, the card always collected, and nothing to charge', async () => {
        const { stripe, calls } = provider([{ body: { id: 'cs_t', url: 'https://checkout.stripe.com/c/pay/cs_t' } }]);
        const result = await stripe.createPayment(input({ flow: 'redirect', amount: 0, paymentMethodToken: undefined, setup: { trialDays: 14, providerPriceId: 'price_trial' } }));
        expect(result).toMatchObject({ providerPaymentId: 'cs_t', status: 'pending', nextAction: { type: 'redirect' } });
        expect(form(calls[0])).toMatchObject({
            mode: 'subscription', 'line_items[0][price]': 'price_trial', 'subscription_data[trial_period_days]': '14', payment_method_collection: 'always',
        });
    });

    it('a trial setup without the Stripe price of the plan is refused before any call', async () => {
        const { stripe, calls } = provider([]);
        const error = await errorOf(stripe.createPayment(input({ flow: 'redirect', amount: 0, paymentMethodToken: undefined, setup: { trialDays: 7, providerPriceId: null } })));
        expect(error.code).toBe('invalid_request');
        expect(calls).toEqual([]);
    });
    it('redirect: a Checkout Session in payment mode with the price of the server', async () => {
        const { stripe, calls } = provider([{ body: { id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' } }]);
        expect(await stripe.createPayment(input({ flow: 'redirect' }))).toEqual({
            providerPaymentId: 'cs_1', status: 'pending', nextAction: { type: 'redirect', url: 'https://checkout.stripe.com/c/pay/cs_1' },
        });
        expect(calls[0].url).toBe('https://api.stripe.com/v1/checkout/sessions');
        expect(calls[0].headers['Idempotency-Key']).toBe('idem-1');
        expect(form(calls[0])).toEqual({
            success_url: 'https://front.example.com/return?payment=PAY-TEST0001', cancel_url: 'https://front.example.com/cancel',
            client_reference_id: 'PAY-TEST0001', 'line_items[0][quantity]': '1', customer_email: 'ana@example.com', mode: 'payment',
            'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': '700',
            'line_items[0][price_data][product_data][name]': 'Pro plan',
            'metadata[tenshi_reference]': 'PAY-TEST0001', 'metadata[tenshi_payment_id]': '42',
            'payment_intent_data[metadata][tenshi_reference]': 'PAY-TEST0001', 'payment_intent_data[metadata][tenshi_payment_id]': '42',
        });
    });

    it('redirect with a Stripe price: subscription mode (Stripe renews it)', async () => {
        const { stripe, calls } = provider([{ body: { id: 'cs_2', url: 'https://checkout.stripe.com/c/pay/cs_2' } }], { API_URL: 'https://stripe.test/' });
        await stripe.createPayment(input({
            flow: 'redirect', customer: { id: 'u1', email: null },
            subscription: { planCode: 'pro', providerPriceId: 'price_123', interval: 'month' },
        }));
        expect(calls[0].url).toBe('https://stripe.test/v1/checkout/sessions');
        const fields = form(calls[0]);
        expect(fields).toMatchObject({ mode: 'subscription', 'line_items[0][price]': 'price_123', 'subscription_data[metadata][tenshi_reference]': 'PAY-TEST0001' });
        expect(fields.customer_email).toBeUndefined();
        expect(fields['line_items[0][price_data][unit_amount]']).toBeUndefined();
    });

    it('a session without url is a provider error', async () => {
        const { stripe } = provider([{ body: { id: 'cs_3' } }]);
        expect((await errorOf(stripe.createPayment(input({ flow: 'redirect' })))).code).toBe('provider_error');
    });
});

describe('StripeProvider: read, cancel, refund, subscriptions', () => {
    it('reads a PaymentIntent and a Checkout Session again', async () => {
        const { stripe, calls } = provider([
            { body: { id: 'pi_1', status: 'succeeded', amount: 700, amount_received: 700, currency: 'usd' } },
            { body: { id: 'pi_1', status: 'processing', amount: 700, amount_received: 0 } },
            { body: { id: 'pi_1', status: 'requires_payment_method', last_payment_error: { code: 'expired_card' } } },
            { body: { id: 'cs_1', payment_status: 'paid', status: 'complete', amount_total: 700, currency: 'usd', subscription: { id: 'sub_1' } } },
            { body: { id: 'cs_1', payment_status: 'no_payment_required', status: 'complete' } },
            { body: { id: 'cs_1', payment_status: 'unpaid', status: 'expired' } },
            { body: { id: 'cs_1', payment_status: 'unpaid', status: 'open' } },
        ]);
        expect(await stripe.retrievePayment('pi_1')).toEqual({ status: 'succeeded', failureReason: null, amount: 700, currency: 'USD' });
        expect(calls[0]).toMatchObject({ url: 'https://api.stripe.com/v1/payment_intents/pi_1?expand[]=payment_method', method: 'GET' });
        expect(await stripe.retrievePayment('pi_1')).toEqual({ status: 'pending', failureReason: null, amount: 700, currency: null });
        expect(await stripe.confirmPayment('pi_1')).toEqual({ status: 'failed', failureReason: 'expired_card', mayRetry: true, amount: null, currency: null });
        expect(await stripe.retrievePayment('cs_1')).toEqual({ status: 'succeeded', amount: 700, currency: 'USD', providerSubscriptionId: 'sub_1' });
        expect(calls[3].url).toMatch(/^https:\/\/api\.stripe\.com\/v1\/checkout\/sessions\/cs_1\?expand/);
        expect((await stripe.retrievePayment('cs_1')).status).toBe('succeeded');
        expect(await stripe.retrievePayment('cs_1')).toEqual({ status: 'canceled', amount: null, currency: null, providerSubscriptionId: null });
        expect((await stripe.retrievePayment('cs_1')).status).toBe('pending');
    });

    it('cancels a PaymentIntent or expires a session, and does not hide that Stripe refused it', async () => {
        const { stripe, calls } = provider([{ body: {} }, { body: {} }, { status: 400, body: { error: { code: 'payment_intent_unexpected_state' } } }]);
        await stripe.cancelPayment('pi_1');
        await stripe.cancelPayment('cs_1');
        expect(calls.map(call => [call.method, call.url])).toEqual([
            ['POST', 'https://api.stripe.com/v1/payment_intents/pi_1/cancel'],
            ['POST', 'https://api.stripe.com/v1/checkout/sessions/cs_1/expire'],
        ]);
        const error = await errorOf(stripe.cancelPayment('pi_1'));
        expect(error.code).toBe('provider_error');
        expect(error.message).toContain('payment_intent_unexpected_state');
    });

    const refundInput = (extra: Record<string, unknown> = {}) => ({
        providerPaymentId: 'pi_1', amount: 250, currency: 'USD', full: false, reason: 'customer asked', idempotencyKey: 'refund-1', reference: 'PAY-TEST0001', ...extra,
    });

    it('refunds part of a PaymentIntent with an idempotency key; a full refund sends no amount', async () => {
        const { stripe, calls } = provider([{ body: { id: 're_1', status: 'succeeded' } }, { body: { id: 're_2', status: 'pending' } }]);
        expect(await stripe.refund(refundInput())).toEqual({ providerRefundId: 're_1', status: 'succeeded' });
        expect(calls[0].url).toBe('https://api.stripe.com/v1/refunds');
        expect(calls[0].headers['Idempotency-Key']).toBe('refund-1');
        // The idempotency key also travels in the metadata (findRefund looks the refund up by it)
        expect(form(calls[0])).toEqual({ payment_intent: 'pi_1', amount: '250', 'metadata[tenshi_reference]': 'PAY-TEST0001',
                                         'metadata[tenshi_refund_key]': 'refund-1', 'metadata[tenshi_reason]': 'customer asked' });

        expect(await stripe.refund(refundInput({ full: true, reason: null }))).toEqual({ providerRefundId: 're_2', status: 'pending' });
        expect(form(calls[1])).toEqual({ payment_intent: 'pi_1', 'metadata[tenshi_reference]': 'PAY-TEST0001', 'metadata[tenshi_refund_key]': 'refund-1' });
    });

    it('Finds a payment whose answer was lost by its id or by the metadata, and a refund by its id or its key', async () => {
        const lookup = { providerPaymentId: null, reference: "PAY-TEST'0001", idempotencyKey: 'payment:42', amount: 700, currency: 'USD', flow: 'direct' as const };
        const { stripe, calls } = provider([
            { body: { data: [{ id: 'pi_9', status: 'succeeded', amount: 700, amount_received: 700, currency: 'usd' }] } },
            { body: { data: [] } },
            { body: { id: 'pi_1', status: 'processing', amount: 700, currency: 'usd' } },
            { body: { id: 're_1', status: 'succeeded' } },
            { body: { data: [{ id: 're_x', metadata: {} }, { id: 're_7', status: 'failed', failure_reason: 'lost', metadata: { tenshi_refund_key: 'refund:5' } }] } },
            { body: { data: [] } },
            { body: { id: 'cs_1', payment_intent: null } },
        ]);
        expect(await stripe.findPayment(lookup)).toEqual({ found: true, providerPaymentId: 'pi_9', status: 'succeeded', failureReason: null, amount: 700, currency: 'USD' });
        expect(decodeURIComponent(calls[0].url)).toContain("/v1/payment_intents/search?query=metadata['tenshi_reference']:'PAY-TEST0001'");
        expect(await stripe.findPayment(lookup)).toEqual({ found: false });
        expect(await stripe.findPayment({ ...lookup, providerPaymentId: 'pi_1' })).toEqual(expect.objectContaining({ found: true, providerPaymentId: 'pi_1', status: 'pending' }));
        const refundLookup = { providerPaymentId: 'pi_1', providerRefundId: 're_1', reference: 'PAY-1', idempotencyKey: 'refund:5', amount: 100,
                               currency: 'USD', full: false, reason: null, requestedAt: new Date() };
        expect(await stripe.findRefund(refundLookup)).toEqual({ found: true, providerRefundId: 're_1', status: 'succeeded' });
        expect(await stripe.findRefund({ ...refundLookup, providerRefundId: null })).toEqual({ found: true, providerRefundId: 're_7', status: 'failed', failureReason: 'lost' });
        expect(calls[4].url).toBe('https://api.stripe.com/v1/refunds?payment_intent=pi_1&limit=100');
        expect(await stripe.findRefund({ ...refundLookup, providerRefundId: null })).toEqual({ found: false });
        expect(await stripe.findRefund({ ...refundLookup, providerRefundId: null, providerPaymentId: 'cs_1' })).toEqual({ found: false });
    });

    it('a checkout session is refunded through its PaymentIntent; failed and canceled refunds are failed', async () => {
        const { stripe, calls } = provider([
            { body: { id: 'cs_1', payment_intent: 'pi_77' } }, { body: { id: 're_3', status: 'failed', failure_reason: 'expired_or_canceled_card' } },
            { body: { id: 're_4', status: 'canceled' } },
            { body: { id: 're_5', status: 'requires_action' } },
        ]);
        expect(await stripe.refund(refundInput({ providerPaymentId: 'cs_1' }))).toEqual({ providerRefundId: 're_3', status: 'failed', failureReason: 'expired_or_canceled_card' });
        expect(calls[0].url).toBe('https://api.stripe.com/v1/checkout/sessions/cs_1');
        expect(form(calls[1]).payment_intent).toBe('pi_77');
        expect(await stripe.refund(refundInput())).toEqual({ providerRefundId: 're_4', status: 'failed', failureReason: 'canceled' });
        expect((await stripe.refund(refundInput())).status).toBe('pending');
    });

    it('a subscription session without PaymentIntent cannot be refunded here', async () => {
        const { stripe } = provider([{ body: { id: 'cs_9', payment_intent: null } }]);
        expect((await errorOf(stripe.refund(refundInput({ providerPaymentId: 'cs_9' })))).code).toBe('refund_not_supported');
    });

    it('cancels a subscription with DELETE /v1/subscriptions/:id', async () => {
        const { stripe, calls } = provider([{ body: { id: 'sub_1', status: 'canceled' } }]);
        await stripe.cancelSubscription('sub_1');
        expect(calls[0]).toMatchObject({ method: 'DELETE', url: 'https://api.stripe.com/v1/subscriptions/sub_1' });
        expect(calls[0].body).toBeUndefined();
    });

    it('2.1v, a subscription that Stripe does not have is a cancel that worked; any other refusal is told', async () => {
        const { stripe } = provider([{ status: 404, body: { error: { code: 'resource_missing' } } }, { status: 500, body: {} }]);
        await expect(stripe.cancelSubscription('sub_gone')).resolves.toBeUndefined();
        await expect(stripe.cancelSubscription('sub_1')).rejects.toBeInstanceOf(PaymentError);
    });

    it('2.1v, a renewal whose webhook never came is read: paid, refused, ended, and nothing while there is no new invoice', async () => {
        const since = new Date(NOW_MS - 86_400_000);
        const second = Math.floor(NOW_MS / 1000);
        const invoice = (extra: Record<string, unknown>) => ({ id: 'in_7', billing_reason: 'subscription_cycle', currency: 'usd', amount_due: 9000, amount_paid: 9000, created: second,
            lines: { data: [{ period: { start: second, end: second + 2_592_000 } }] }, ...extra });
        const held = (latest_invoice: unknown, status = 'active') => ({ body: { id: 'sub_1', status, latest_invoice } });
        const { stripe, calls } = provider([
            held(invoice({ status: 'paid' })), held(invoice({ status: 'open', attempt_count: 1, amount_paid: 0 }), 'past_due'), held(invoice({ status: 'draft', attempt_count: 0 })),
            held(invoice({ status: 'paid', created: second - 2_592_000 })), held(null, 'canceled'), { status: 404, body: { error: { code: 'resource_missing' } } }, { status: 503, body: {} },
        ]);
        const dates = { periodStart: new Date(second * 1000).toISOString(), periodEnd: new Date((second + 2_592_000) * 1000).toISOString() };
        expect(await stripe.subscriptionNews('sub_1', since)).toEqual([expect.objectContaining({ kind: 'subscription_renewed', providerSubscriptionId: 'sub_1', chargeId: 'in_7', amount: 9000, currency: 'USD', ...dates })]);
        expect(calls[0]).toMatchObject({ method: 'GET', url: 'https://api.stripe.com/v1/subscriptions/sub_1?expand[]=latest_invoice' });
        expect(await stripe.subscriptionNews('sub_1', since)).toEqual([expect.objectContaining({ kind: 'subscription_failed', ...dates })]);
        // Not charged yet, or the invoice of the period before
        expect(await stripe.subscriptionNews('sub_1', since)).toEqual([]);
        expect(await stripe.subscriptionNews('sub_1', since)).toEqual([]);
        const ended = [expect.objectContaining({ kind: 'subscription_canceled', providerSubscriptionId: 'sub_1' })];
        expect(await stripe.subscriptionNews('sub_1', since)).toEqual(ended);
        expect(await stripe.subscriptionNews('sub_1', since)).toEqual(ended);
        await expect(stripe.subscriptionNews('sub_1', since)).rejects.toBeInstanceOf(PaymentError);
    });

    it('cancels at the end of the period and resumes with cancel_at_period_end (a trial keeps its access and is charged nothing)', async () => {
        const { stripe, calls } = provider([{ body: { id: 'sub_2', cancel_at_period_end: true } }, { body: { id: 'sub_2', cancel_at_period_end: false } }]);
        await stripe.cancelSubscriptionAtPeriodEnd('sub_2');
        await stripe.resumeSubscription('sub_2');
        expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://api.stripe.com/v1/subscriptions/sub_2' });
        expect(form(calls[0])).toEqual({ cancel_at_period_end: 'true' });
        expect(calls[1]).toMatchObject({ method: 'POST', url: 'https://api.stripe.com/v1/subscriptions/sub_2' });
        expect(form(calls[1])).toEqual({ cancel_at_period_end: 'false' });
    });
});

describe('StripeProvider: Stripe-Signature and the meaning of the webhooks', () => {
    const intentEvent = (type: string, object: Record<string, unknown> = {}) => ({
        id: `evt_${type}`, type, data: { object: { id: 'pi_1', amount: 700, amount_received: 700, currency: 'usd', metadata: { tenshi_reference: 'PAY-TEST0001' }, ...object } },
    });

    it('accepts a valid signature and refuses a wrong secret, an old timestamp and a missing header', async () => {
        const { stripe } = provider();
        const event = intentEvent('payment_intent.succeeded');
        const body = JSON.stringify(event);
        expect(await stripe.parseWebhook(webhook(event))).toHaveLength(1);

        const wrong = await errorOf(stripe.parseWebhook(webhook(event, stripeSignature(body, 'whsec_other'))));
        expect(wrong.code).toBe('invalid_signature');
        expect(wrong.message).not.toContain(WEBHOOK_SECRET);
        const old = await errorOf(stripe.parseWebhook(webhook(event, stripeSignature(body, WEBHOOK_SECRET, NOW_MS / 1000 - 301))));
        expect(old.message).toContain('tolerance');
        expect((await errorOf(stripe.parseWebhook({ rawBody: Buffer.from(body), headers: {} }))).code).toBe('invalid_signature');
        // A body changed after it was signed
        expect((await errorOf(stripe.parseWebhook({ rawBody: Buffer.from(body.replace('700', '1')), headers: { 'stripe-signature': stripeSignature(body) } }))).code)
            .toBe('invalid_signature');
    });

    it('uses WEBHOOK_TOLERANCE_SECONDS when it is set', async () => {
        const { stripe } = provider([], { WEBHOOK_TOLERANCE_SECONDS: 3600 });
        const event = intentEvent('payment_intent.succeeded');
        const header = stripeSignature(JSON.stringify(event), WEBHOOK_SECRET, NOW_MS / 1000 - 1000);
        expect(await stripe.parseWebhook(webhook(event, header))).toHaveLength(1);
    });

    it('maps the PaymentIntent events', async () => {
        const { stripe } = provider();
        expect(await stripe.parseWebhook(webhook(intentEvent('payment_intent.succeeded')))).toEqual([{
            eventId: 'evt_payment_intent.succeeded', type: 'payment_intent.succeeded', kind: 'payment', status: 'succeeded',
            providerPaymentId: 'pi_1', reference: 'PAY-TEST0001', amount: 700, currency: 'USD', failureReason: null,
        }]);
        expect((await stripe.parseWebhook(webhook(intentEvent('payment_intent.payment_failed', { amount_received: 0, last_payment_error: { code: 'card_declined' } }))))[0])
            .toMatchObject({ status: 'failed', failureReason: 'card_declined', amount: 700 });
        expect((await stripe.parseWebhook(webhook(intentEvent('payment_intent.payment_failed', { metadata: undefined, currency: undefined }))))[0])
            .toMatchObject({ failureReason: 'payment_failed', reference: null, currency: null });
        expect((await stripe.parseWebhook(webhook(intentEvent('payment_intent.canceled'))))[0].status).toBe('canceled');
        expect((await stripe.parseWebhook(webhook(intentEvent('payment_intent.processing'))))[0].status).toBe('pending');
        expect((await stripe.parseWebhook(webhook(intentEvent('payment_intent.requires_action'))))[0].status).toBe('requires_action');
    });

    it('maps the Checkout Session events (with the subscription Stripe created)', async () => {
        const { stripe } = provider();
        const session = (type: string, object: Record<string, unknown>) => ({ id: `evt_${type}`, type, data: { object: { id: 'cs_1', ...object } } });
        expect((await stripe.parseWebhook(webhook(session('checkout.session.completed', {
            payment_status: 'paid', client_reference_id: 'PAY-TEST0001', amount_total: 700, currency: 'usd', subscription: 'sub_9',
        }))))[0]).toEqual({
            eventId: 'evt_checkout.session.completed', type: 'checkout.session.completed', kind: 'payment', status: 'succeeded', providerPaymentId: 'cs_1',
            reference: 'PAY-TEST0001', amount: 700, currency: 'USD', providerSubscriptionId: 'sub_9', failureReason: null,
        });
        expect((await stripe.parseWebhook(webhook(session('checkout.session.completed', { payment_status: 'unpaid', metadata: { tenshi_reference: 'PAY-2' } }))))[0])
            .toMatchObject({ status: 'pending', reference: 'PAY-2', amount: null, providerSubscriptionId: null });
        expect((await stripe.parseWebhook(webhook(session('checkout.session.completed', { payment_status: 'no_payment_required' }))))[0])
            .toMatchObject({ status: 'succeeded', reference: null });
        expect((await stripe.parseWebhook(webhook(session('checkout.session.async_payment_succeeded', {}))))[0].status).toBe('succeeded');
        expect((await stripe.parseWebhook(webhook(session('checkout.session.async_payment_failed', {}))))[0])
            .toMatchObject({ status: 'failed', failureReason: 'async_payment_failed' });
        expect((await stripe.parseWebhook(webhook(session('checkout.session.expired', {}))))[0].status).toBe('canceled');
        expect((await stripe.parseWebhook(webhook(session('checkout.session.something_else', {}))))[0].kind).toBe('ignored');
    });

    it('maps refunds and the renewals of the subscriptions Stripe renews', async () => {
        const { stripe } = provider();
        const event = (type: string, object: Record<string, unknown>) => ({ id: `evt_${type}`, type, data: { object } });
        expect((await stripe.parseWebhook(webhook(event('charge.refunded', { payment_intent: 'pi_1', amount_refunded: 250, currency: 'usd' }))))[0])
            .toEqual({ eventId: 'evt_charge.refunded', type: 'charge.refunded', kind: 'refund', providerPaymentId: 'pi_1', currency: 'USD', refundAmount: 250 });
        expect((await stripe.parseWebhook(webhook(event('invoice.paid', { subscription: 'sub_1', billing_reason: 'subscription_cycle', amount_paid: 700, currency: 'usd' }))))[0])
            .toMatchObject({ kind: 'subscription_renewed', status: 'succeeded', providerSubscriptionId: 'sub_1', amount: 700, currency: 'USD' });
        // Newer API versions: invoice.parent.subscription_details.subscription
        expect((await stripe.parseWebhook(webhook(event('invoice.paid', {
            parent: { subscription_details: { subscription: 'sub_2' } }, billing_reason: 'subscription_cycle', amount_paid: 700,
        }))))[0]).toMatchObject({ kind: 'subscription_renewed', providerSubscriptionId: 'sub_2', currency: null });
        // 2.1v: the charge and the period it pays (the line that ends last: invoice.period_end is of the period before)
        const line = (start: string, end: string) => ({ period: { start: Date.parse(start) / 1000, end: Date.parse(end) / 1000 } });
        expect((await stripe.parseWebhook(webhook(event('invoice.paid', { id: 'in_3', subscription: 'sub_1', billing_reason: 'subscription_cycle', amount_paid: 700, period_end: 5,
            lines: { data: [line('2026-02-10T00:00:00Z', '2026-02-28T00:00:00Z'), line('2026-02-28T00:00:00Z', '2026-03-31T00:00:00Z')] } }))))[0])
            .toMatchObject({ chargeId: 'in_3', periodStart: '2026-02-28T00:00:00.000Z', periodEnd: '2026-03-31T00:00:00.000Z' });
        // A card that was declined is a try, not the end of the payment
        expect((await stripe.parseWebhook(webhook(event('payment_intent.payment_failed', { id: 'pi_1' }))))[0]).toMatchObject({ kind: 'payment', status: 'failed', mayRetry: true });
        expect((await stripe.parseWebhook(webhook(event('checkout.session.async_payment_failed', { id: 'cs_1' }))))[0].mayRetry).toBeUndefined();
        // The first invoice is the checkout itself (checkout.session.completed activates it)
        expect((await stripe.parseWebhook(webhook(event('invoice.paid', { subscription: 'sub_1', billing_reason: 'subscription_create' }))))[0].kind).toBe('ignored');
        expect((await stripe.parseWebhook(webhook(event('invoice.payment_failed', { subscription: 'sub_1', amount_due: 700 }))))[0])
            .toMatchObject({ kind: 'subscription_failed', status: 'failed', amount: 700, failureReason: 'invoice_payment_failed' });
        expect((await stripe.parseWebhook(webhook(event('invoice.payment_failed', { subscription: 'sub_1' }))))[0].amount).toBeNull();
        expect((await stripe.parseWebhook(webhook(event('invoice.paid', { billing_reason: 'manual' }))))[0].kind).toBe('ignored');
        expect((await stripe.parseWebhook(webhook(event('customer.subscription.deleted', { id: 'sub_1' }))))[0])
            .toMatchObject({ kind: 'subscription_canceled', providerSubscriptionId: 'sub_1' });
        expect((await stripe.parseWebhook(webhook(event('customer.created', { id: 'cus_1' }))))[0])
            .toEqual({ eventId: 'evt_customer.created', type: 'customer.created', kind: 'ignored' });
    });

    it('a signed webhook without id or without JSON is an invalid request', async () => {
        const { stripe } = provider();
        expect((await errorOf(stripe.parseWebhook(webhook({ type: 'payment_intent.succeeded', data: {} })))).code).toBe('invalid_request');
        const text = 'not json';
        expect((await errorOf(stripe.parseWebhook({ rawBody: Buffer.from(text), headers: { 'stripe-signature': stripeSignature(text) } }))).code)
            .toBe('invalid_request');
        // An event without data.object is read as an empty object
        expect((await stripe.parseWebhook(webhook({ id: 'evt_x', type: 'payment_intent.succeeded' })))[0])
            .toMatchObject({ kind: 'payment', providerPaymentId: null, amount: null });
    });
});

describe('StripeProvider: errors of the API never carry the keys', () => {
    it('an error status, a body that is not JSON, a network failure and a timeout are provider errors', async () => {
        const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
        const { stripe } = provider([
            { status: 402, body: { error: { code: 'card_declined', message: 'Your card was declined.' } } },
            { status: 200, text: '<html>oops</html>' },
            new Error('ECONNREFUSED'),
            timeout,
            { status: 500, text: '' },
        ]);
        const declined = await errorOf(stripe.createPayment(input()));
        expect(declined.code).toBe('provider_error');
        expect(declined.message).toContain('402');
        expect(declined.message).toContain('card_declined');
        expect((await errorOf(stripe.createPayment(input()))).message).toContain('answered 200');
        expect((await errorOf(stripe.createPayment(input()))).message).toContain('cannot be reached');
        expect((await errorOf(stripe.createPayment(input()))).message).toContain('no answer in 5000 ms');
        const server = await errorOf(stripe.createPayment(input()));
        for (const message of [declined.message, server.message]) {
            expect(message).not.toContain(SECRET_KEY);
            expect(message).not.toContain('pm_card_visa');
        }
    });
});
