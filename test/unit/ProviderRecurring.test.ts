import { createHmac } from 'crypto';
import { StripeProvider, cardSummaryOf } from '@TenshiJS/payments/providers/StripeProvider';
import { PayPalProvider, methodOfPayPalSource } from '@TenshiJS/payments/providers/PayPalProvider';
import { TilopayProvider } from '@TenshiJS/payments/providers/TilopayProvider';
import { PaymentError } from '@TenshiJS/payments/PaymentErrors';
import { CreatePaymentInput } from '@TenshiJS/payments/PaymentTypes';

/*
    Phase 2.1n against fetch doubles (no network): pause and resume of the subscriptions the provider renews, the change of plan,
    the brand and last 4 digits of the card, the public values for the front end and the trial cycle of a PayPal plan.
    Every request is checked against what the official documentation of the provider says (the pages are quoted in the adapters).
*/

const NOW_MS = 1_767_225_600_000;
const WEBHOOK_SECRET = 'whsec_fake_for_tests';

interface Call { url: string; method: string; body: string | undefined }

function fetchDouble(answers: Array<{ status?: number; body?: unknown } | Error>) {
    const calls: Call[] = [];
    const impl = jest.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: String(init?.method), body: init?.body as string | undefined });
        const next = answers.shift();
        if (next === undefined) throw new Error('unexpected call');
        if (next instanceof Error) throw next;
        // A 204 has no body (the Response of Node refuses one)
        return new Response(next.status === 204 ? null : JSON.stringify(next.body ?? {}), { status: next.status ?? 200 });
    });
    return { impl, calls };
}

const form = (call: Call) => Object.fromEntries(new URLSearchParams(call.body ?? ''));
const json = (call: Call) => JSON.parse(call.body ?? '{}');

function stripeWith(answers: Array<{ status?: number; body?: unknown } | Error> = [], settings: Record<string, unknown> = {}) {
    const fetch = fetchDouble(answers);
    const stripe = new StripeProvider({ ENABLED: true, SECRET_KEY: 'sk_test_fake', WEBHOOK_SECRET, PUBLISHABLE_KEY: 'pk_test_public', ...settings },
        { timeoutMs: 5000, fetchImpl: fetch.impl as any, now: () => NOW_MS });
    return { stripe, calls: fetch.calls };
}

const TOKEN = { body: { access_token: 'A21-token', expires_in: 32400 } };

function paypalWith(answers: Array<{ status?: number; body?: unknown } | Error> = [], settings: Record<string, unknown> = {}) {
    const fetch = fetchDouble(answers);
    const paypal = new PayPalProvider({ ENABLED: true, MODE: 'sandbox', CLIENT_ID: 'client-id-public', CLIENT_SECRET: 'paypal-secret-fake', WEBHOOK_ID: 'WH-1', ...settings },
        { timeoutMs: 5000, fetchImpl: fetch.impl as any, now: () => NOW_MS });
    return { paypal, calls: fetch.calls };
}

function input(extra: Partial<CreatePaymentInput> = {}): CreatePaymentInput {
    return {
        paymentId: 7, reference: 'PAY-REC00001', amount: 700, currency: 'USD', flow: 'redirect', description: 'Pro plan',
        customer: { id: 'u1', email: 'ana@example.com' }, returnUrl: 'https://front.example.com/return', cancelUrl: 'https://front.example.com/cancel',
        idempotencyKey: 'idem-rec-1', ...extra,
    };
}

async function errorOf(promise: Promise<unknown>): Promise<PaymentError> {
    const error = await promise.then(() => null, (failure) => failure);
    expect(error).toBeInstanceOf(PaymentError);
    return error;
}

describe('Stripe: pause and resume of a subscription it renews', () => {
    it('pauses with pause_collection[behavior]=void (the invoices made while paused are voided)', async () => {
        const { stripe, calls } = stripeWith([{ body: { id: 'sub_1' } }]);
        await stripe.pauseRecurring!('sub_1');
        expect(calls[0]).toMatchObject({ url: 'https://api.stripe.com/v1/subscriptions/sub_1', method: 'POST' });
        expect(form(calls[0])).toEqual({ 'pause_collection[behavior]': 'void' });
    });

    it('resumes: removes the pause and moves the next charge to the new end of the period with trial_end and no proration', async () => {
        const { stripe, calls } = stripeWith([{ body: { id: 'sub_1' } }]);
        const next = new Date(NOW_MS + 20 * 86_400_000);
        expect(await stripe.resumeRecurring!('sub_1', { nextBillingAt: next })).toEqual({ outcome: 'resumed' });
        expect(form(calls[0])).toEqual({ pause_collection: '', trial_end: String(Math.floor(next.getTime() / 1000)), proration_behavior: 'none' });
    });

    it('a date that is not in the future only removes the pause (Stripe needs a trial_end in the future)', async () => {
        const { stripe, calls } = stripeWith([{ body: {} }, { body: {} }]);
        await stripe.resumeRecurring!('sub_1', { nextBillingAt: new Date(NOW_MS - 1000) });
        await stripe.resumeRecurring!('sub_1', { nextBillingAt: null });
        expect(form(calls[0])).toEqual({ pause_collection: '' });
        expect(form(calls[1])).toEqual({ pause_collection: '' });
    });

    it('a failure of Stripe is thrown (the caller logs it and the job tries again)', async () => {
        const { stripe } = stripeWith([{ status: 500, body: {} }]);
        expect((await errorOf(stripe.pauseRecurring!('sub_1'))).code).toBe('provider_unavailable');
    });
});

describe('Stripe: the card and the public key', () => {
    it('only the brand and the last 4 digits of an expanded PaymentMethod are kept; an id or a non card says nothing', () => {
        expect(cardSummaryOf({ id: 'pm_1', card: { brand: 'visa', last4: '4242', exp_month: 1, number: 'never' } })).toEqual({ brand: 'visa', last4: '4242', type: 'card' });
        expect(cardSummaryOf('pm_1')).toBeNull();
        expect(cardSummaryOf({ id: 'pm_1', type: 'sepa_debit' })).toBeNull();
        expect(cardSummaryOf({ card: { brand: 'visa', last4: '42' } })).toBeNull();
    });

    it('the direct flow expands the payment method and answers its brand and last 4', async () => {
        const { stripe, calls } = stripeWith([{ body: { id: 'pi_1', status: 'succeeded', payment_method: { id: 'pm_1', card: { brand: 'mastercard', last4: '4444' } } } }]);
        const result = await stripe.createPayment(input({ flow: 'direct', paymentMethodToken: 'pm_1' }));
        expect(form(calls[0])['expand[0]']).toBe('payment_method');
        expect(result.paymentMethod).toEqual({ brand: 'mastercard', last4: '4444', type: 'card' });
    });

    it('reads a PaymentIntent and a Checkout Session with the method expanded', async () => {
        const { stripe, calls } = stripeWith([
            { body: { id: 'pi_1', status: 'succeeded', amount: 700, currency: 'usd', payment_method: { card: { brand: 'visa', last4: '4242' } } } },
            { body: { id: 'cs_1', payment_status: 'no_payment_required', status: 'complete', subscription: { id: 'sub_1', default_payment_method: { card: { brand: 'amex', last4: '0005' } } } } },
        ]);
        expect((await stripe.retrievePayment('pi_1')).paymentMethod).toEqual({ brand: 'visa', last4: '4242', type: 'card' });
        expect(calls[0].url).toContain('expand[]=payment_method');
        const session = await stripe.retrievePayment('cs_1');
        expect(session.paymentMethod).toEqual({ brand: 'amex', last4: '0005', type: 'card' });
        expect(session.providerSubscriptionId).toBe('sub_1');
        expect(calls[1].url).toContain('expand[]=subscription.default_payment_method');
    });

    it('the webhook of a paid intent reads the card once more; when that fails the payment still goes through without it', async () => {
        const event = { id: 'evt_1', type: 'payment_intent.succeeded', data: { object: { id: 'pi_1', amount: 700, currency: 'usd', metadata: { tenshi_reference: 'PAY-REC00001' } } } };
        const body = JSON.stringify(event);
        const signed = { rawBody: Buffer.from(body), headers: { 'stripe-signature': `t=${NOW_MS / 1000},v1=${createHmac('sha256', WEBHOOK_SECRET).update(`${NOW_MS / 1000}.${body}`).digest('hex')}` } };
        const good = stripeWith([{ body: { id: 'pi_1', payment_method: { card: { brand: 'visa', last4: '4242' } } } }]);
        expect((await good.stripe.parseWebhook(signed))[0]).toMatchObject({ kind: 'payment', status: 'succeeded', paymentMethod: { brand: 'visa', last4: '4242' } });
        const bad = stripeWith([{ status: 500, body: {} }]);
        const [meaning] = await bad.stripe.parseWebhook(signed);
        expect(meaning).toMatchObject({ kind: 'payment', status: 'succeeded' });
        expect(meaning.paymentMethod).toBeUndefined();
    });

    it('public_config is only the publishable key (never the secret key or the webhook secret), null when it is empty', () => {
        const config = stripeWith([]).stripe.publicConfig!();
        expect(config).toEqual({ publishable_key: 'pk_test_public' });
        expect(JSON.stringify(config)).not.toContain('sk_test_fake');
        expect(JSON.stringify(config)).not.toContain(WEBHOOK_SECRET);
        expect(stripeWith([], { PUBLISHABLE_KEY: '' }).stripe.publicConfig!()).toBeNull();
    });
});

describe('PayPal: suspend, resume and change of plan', () => {
    it('pauses with /suspend and a reason', async () => {
        const { paypal, calls } = paypalWith([TOKEN, { status: 204, body: {} }]);
        await paypal.pauseRecurring!('I-SUB-1');
        expect(calls[1]).toMatchObject({ url: 'https://api-m.sandbox.paypal.com/v1/billing/subscriptions/I-SUB-1/suspend', method: 'POST' });
        expect(json(calls[1]).reason).toBeTruthy();
    });

    it('resumes by ENDING the subscription: PayPal cannot move its next billing date, so activating could charge days the customer did not have', async () => {
        const { paypal, calls } = paypalWith([TOKEN, { status: 204, body: {} }]);
        expect(await paypal.resumeRecurring!('I-SUB-1', { nextBillingAt: new Date(NOW_MS + 86_400_000) })).toEqual({ outcome: 'ended' });
        expect(calls[1].url).toBe('https://api-m.sandbox.paypal.com/v1/billing/subscriptions/I-SUB-1/cancel');
        expect(calls.some(call => call.url.endsWith('/activate'))).toBe(false);
    });

    it('every change of plan ENDS the PayPal subscription (never revise: an approval the buyer never gives would keep the old price)', async () => {
        const month = { unit: 'month' as const, count: 1 };
        for (const extra of [{ when: 'now' as const, providerPlanId: 'P-HIGH' }, { when: 'next_cycle' as const, providerPlanId: 'P-LOW' }, { when: 'next_cycle' as const, providerPlanId: null }]) {
            const { paypal, calls } = paypalWith([TOKEN, { status: 204, body: {} }]);
            const result = await paypal.changeRecurringPlan!({ providerSubscriptionId: 'I-SUB-1', returnUrl: 'https://a.example.com', cancelUrl: 'https://b.example.com',
                                                               quantity: 1, interval: month, nextBillingAt: null, ...extra });
            expect(result).toEqual({ approvalUrl: null, ended: true });
            expect(calls[1].url).toBe('https://api-m.sandbox.paypal.com/v1/billing/subscriptions/I-SUB-1/cancel');
            expect(calls.some(call => call.url.endsWith('/revise'))).toBe(false);
        }
    });

    it('ending a subscription that is already over at PayPal is a success; any other refusal is thrown', async () => {
        const over = paypalWith([TOKEN, { status: 422, body: { name: 'UNPROCESSABLE_ENTITY' } }, { body: { id: 'I-SUB-1', status: 'CANCELLED' } }]);
        await expect(over.paypal.cancelSubscription('I-SUB-1')).resolves.toBeUndefined();
        expect(over.calls[2]).toMatchObject({ url: 'https://api-m.sandbox.paypal.com/v1/billing/subscriptions/I-SUB-1', method: 'GET' });

        const active = paypalWith([TOKEN, { status: 422, body: { name: 'UNPROCESSABLE_ENTITY' } }, { body: { id: 'I-SUB-1', status: 'ACTIVE' } }]);
        await expect(active.paypal.cancelSubscription('I-SUB-1')).rejects.toBeInstanceOf(PaymentError);
    });
});

describe('Stripe: a change of plan of a subscription it renews', () => {
    const change = (extra: Record<string, unknown> = {}) => ({
        providerSubscriptionId: 'sub_1', providerPlanId: 'price_low', quantity: 1, when: 'next_cycle' as const, interval: { unit: 'month' as const, count: 1 },
        nextBillingAt: null as Date | null, returnUrl: 'https://a.example.com', cancelUrl: 'https://b.example.com', ...extra,
    });
    const subscription = (interval: string, count: number, priceId = 'price_high', quantity?: number) =>
        ({ body: { id: 'sub_1', items: { data: [{ id: 'si_1', ...(quantity === undefined ? {} : { quantity }), price: { id: priceId, recurring: { interval, interval_count: count } } }] } } });

    it('2.1r: another number of seats on the same price sends only the quantity: no proration at Stripe and its billing date stays', async () => {
        // More seats, already charged by Tenshi for the time left: nothing that moves the billing anchor (no trial_end) goes with it
        const { stripe, calls } = stripeWith([subscription('month', 1, 'price_low', 3), { body: {} }]);
        expect(await stripe.changeRecurringPlan!(change({ quantity: 5 }))).toEqual({ approvalUrl: null, ended: false });
        expect(form(calls[1])).toEqual({ 'items[0][id]': 'si_1', 'items[0][price]': 'price_low', 'items[0][quantity]': '5', proration_behavior: 'none' });

        // Fewer seats from the next cycle: the same call; the same number of seats sends nothing
        const fewer = stripeWith([subscription('month', 1, 'price_low', 5), { body: {} }]);
        await fewer.stripe.changeRecurringPlan!(change({ quantity: 4 }));
        expect(form(fewer.calls[1])).toEqual({ 'items[0][id]': 'si_1', 'items[0][price]': 'price_low', 'items[0][quantity]': '4', proration_behavior: 'none' });
        const same = stripeWith([subscription('month', 1, 'price_low', 5)]);
        await same.stripe.changeRecurringPlan!(change({ quantity: 5 }));
        expect(same.calls).toHaveLength(1);
    });

    it('same interval: re-prices the item in place with proration_behavior=none (nothing charged now, the next invoice is the new price)', async () => {
        const { stripe, calls } = stripeWith([subscription('month', 1), { body: { id: 'sub_1' } }]);
        expect(await stripe.changeRecurringPlan!(change())).toEqual({ approvalUrl: null, ended: false });
        expect(calls[0]).toMatchObject({ url: 'https://api.stripe.com/v1/subscriptions/sub_1', method: 'GET' });
        expect(calls[1]).toMatchObject({ url: 'https://api.stripe.com/v1/subscriptions/sub_1', method: 'POST' });
        expect(form(calls[1])).toEqual({ 'items[0][id]': 'si_1', 'items[0][price]': 'price_low', 'items[0][quantity]': '1', proration_behavior: 'none' });
    });

    it('an upgrade already paid in Tenshi is re-priced the same way and its next charge moves to the end of the NEW period (never the old date)', async () => {
        const end = new Date(NOW_MS + 30 * 86_400_000);
        const { stripe, calls } = stripeWith([subscription('month', 1, 'price_low'), { body: {} }]);
        expect(await stripe.changeRecurringPlan!(change({ when: 'now', providerPlanId: 'price_high', nextBillingAt: end }))).toEqual({ approvalUrl: null, ended: false });
        expect(form(calls[1])).toEqual({ 'items[0][id]': 'si_1', 'items[0][price]': 'price_high', 'items[0][quantity]': '1',
                                         trial_end: String(Math.floor(end.getTime() / 1000)), proration_behavior: 'none' });
    });

    it('a date that is not in the future does not move the billing date (Stripe needs a trial_end in the future)', async () => {
        const { stripe, calls } = stripeWith([subscription('month', 1, 'price_low'), { body: {} }]);
        await stripe.changeRecurringPlan!(change({ when: 'now', providerPlanId: 'price_high', nextBillingAt: new Date(NOW_MS - 1000) }));
        expect(form(calls[1]).trial_end).toBeUndefined();
    });

    it('already on that price (a retry or an undo): the item is not sent; only a date to move is', async () => {
        const { stripe, calls } = stripeWith([subscription('month', 1, 'price_low')]);
        expect(await stripe.changeRecurringPlan!(change())).toEqual({ approvalUrl: null, ended: false });
        expect(calls).toHaveLength(1);

        const end = new Date(NOW_MS + 30 * 86_400_000);
        const retry = stripeWith([subscription('month', 1, 'price_low'), { body: {} }]);
        await retry.stripe.changeRecurringPlan!(change({ when: 'now', nextBillingAt: end }));
        expect(form(retry.calls[1])).toEqual({ trial_end: String(Math.floor(end.getTime() / 1000)), proration_behavior: 'none' });
    });

    it('another interval, no Stripe price, no interval or no item: the subscription is ENDED (Stripe would bill the whole new price at once)', async () => {
        const cases: Array<{ answers: Array<{ status?: number; body?: unknown }>; extra: Record<string, unknown> }> = [
            { answers: [subscription('month', 1), { body: {} }], extra: { interval: { unit: 'year', count: 1 } } },
            { answers: [subscription('month', 1), { body: {} }], extra: { interval: { unit: 'month', count: 3 } } },
            { answers: [{ body: {} }], extra: { providerPlanId: null } },
            { answers: [{ body: {} }], extra: { interval: null } },
            { answers: [{ body: { id: 'sub_1', items: { data: [] } } }, { body: {} }], extra: {} },
        ];
        for (const { answers, extra } of cases) {
            const { stripe, calls } = stripeWith(answers);
            expect(await stripe.changeRecurringPlan!(change(extra))).toEqual({ approvalUrl: null, ended: true });
            expect(calls[calls.length - 1]).toMatchObject({ url: 'https://api.stripe.com/v1/subscriptions/sub_1', method: 'DELETE' });
            expect(calls.some(call => call.method === 'POST')).toBe(false);
        }
    });

    it('a failure of Stripe is thrown (the caller ends the subscription instead)', async () => {
        const { stripe } = stripeWith([{ status: 500, body: {} }]);
        expect((await errorOf(stripe.changeRecurringPlan!(change()))).code).toBe('provider_unavailable');
    });

    it('ending a subscription that is already over at Stripe is a success; any other refusal is thrown', async () => {
        const over = stripeWith([{ status: 400, body: { error: { code: 'resource_missing' } } }, { body: { id: 'sub_1', status: 'canceled' } }]);
        await expect(over.stripe.cancelSubscription('sub_1')).resolves.toBeUndefined();
        expect(over.calls[1]).toMatchObject({ url: 'https://api.stripe.com/v1/subscriptions/sub_1', method: 'GET' });

        const active = stripeWith([{ status: 400, body: { error: { code: 'resource_missing' } } }, { body: { id: 'sub_1', status: 'active' } }]);
        await expect(active.stripe.cancelSubscription('sub_1')).rejects.toBeInstanceOf(PaymentError);
    });
});

describe('PayPal: how the customer paid', () => {
    it('a card says its brand and last digits; the PayPal wallet has no digits', () => {
        expect(methodOfPayPalSource({ card: { brand: 'VISA', last_digits: '1881', type: 'CREDIT' } })).toEqual({ brand: 'visa', last4: '1881', type: 'card' });
        expect(methodOfPayPalSource({ paypal: { email_address: 'x@example.com', account_id: 'A1' } })).toEqual({ brand: 'paypal', last4: null, type: 'wallet' });
        expect(methodOfPayPalSource({ card: { brand: 'VISA' } })).toBeNull();
        expect(methodOfPayPalSource(undefined)).toBeNull();
    });

    it('the capture of an order answers the method of its payment_source', async () => {
        const order = (source: unknown) => ({ body: { id: 'ORDER-1', status: 'COMPLETED', payment_source: source,
            purchase_units: [{ payments: { captures: [{ id: 'CAP-1', status: 'COMPLETED', amount: { value: '7.00', currency_code: 'USD' } }] } }] } });
        const card = paypalWith([TOKEN, order({ card: { brand: 'MASTERCARD', last_digits: '0004' } })]);
        expect((await card.paypal.confirmPayment('ORDER-1')).paymentMethod).toEqual({ brand: 'mastercard', last4: '0004', type: 'card' });
        const wallet = paypalWith([TOKEN, order({ paypal: { email_address: 'x@example.com' } })]);
        expect((await wallet.paypal.confirmPayment('ORDER-1')).paymentMethod).toEqual({ brand: 'paypal', last4: null, type: 'wallet' });
    });

    it('a subscription says how its subscriber pays', async () => {
        const { paypal } = paypalWith([TOKEN, { body: { id: 'I-SUB-1', status: 'ACTIVE', subscriber: { payer_id: 'PAYER1', email_address: 'x@example.com' } } }]);
        expect((await paypal.retrievePayment('I-SUB-1')).paymentMethod).toEqual({ brand: 'paypal', last4: null, type: 'wallet' });
    });

    it('public_config is only the client id (never the client secret), null when it is empty', () => {
        const config = paypalWith([]).paypal.publicConfig!();
        expect(config).toEqual({ client_id: 'client-id-public' });
        expect(JSON.stringify(config)).not.toContain('paypal-secret-fake');
        expect(paypalWith([], { CLIENT_ID: '' }).paypal.publicConfig!()).toBeNull();
    });
});

describe('PayPal: the trial cycle of the plan must be the trial_days of the price', () => {
    const plan = (cycles: unknown[], status = 'ACTIVE') => ({ body: { id: 'P-1', status, billing_cycles: cycles } });
    const trial = (unit: string, count: number, total: number) => ({ tenure_type: 'TRIAL', sequence: 1, total_cycles: total, frequency: { interval_unit: unit, interval_count: count } });
    const regular = { tenure_type: 'REGULAR', sequence: 2, total_cycles: 0, frequency: { interval_unit: 'MONTH', interval_count: 1 } };

    it('says what differs and says nothing when it matches', async () => {
        expect(await paypalWith([TOKEN, plan([trial('DAY', 7, 1), regular])]).paypal.trialCycleProblem('P-1', 7)).toBeNull();
        expect(await paypalWith([TOKEN, plan([trial('WEEK', 1, 1), regular])]).paypal.trialCycleProblem('P-1', 7)).toBeNull();
        expect(await paypalWith([TOKEN, plan([trial('MONTH', 1, 1), regular])]).paypal.trialCycleProblem('P-1', 30)).toBeNull();
        expect(await paypalWith([TOKEN, plan([regular])]).paypal.trialCycleProblem('P-1', 0)).toBeNull();
        expect(await paypalWith([TOKEN, plan([trial('DAY', 14, 1), regular])]).paypal.trialCycleProblem('P-1', 7)).toMatch(/14 days.*trial_days of the price \(7\)/);
        expect(await paypalWith([TOKEN, plan([regular])]).paypal.trialCycleProblem('P-1', 7)).toMatch(/0 trial cycles/);
        expect(await paypalWith([TOKEN, plan([trial('DAY', 7, 1), regular])]).paypal.trialCycleProblem('P-1', 0)).toMatch(/trial_days 0/);
        expect(await paypalWith([TOKEN, plan([regular], 'INACTIVE')]).paypal.trialCycleProblem('P-1', 0)).toMatch(/not ACTIVE/);
    });

    it('creating the subscription with a plan whose trial is another length answers plan_trial_mismatch and creates nothing', async () => {
        const { paypal, calls } = paypalWith([TOKEN, plan([trial('DAY', 14, 1), regular])], { RENEWAL: 'automatic' });
        const error = await errorOf(paypal.createPayment(input({ amount: 0, setup: { trialDays: 7, providerPriceId: 'P-1' } })));
        expect(error.code).toBe('plan_trial_mismatch');
        expect(calls.some(call => call.url.endsWith('/v1/billing/subscriptions'))).toBe(false);
    });

    it('a matching plan creates the subscription', async () => {
        const created = { body: { id: 'I-SUB-2', links: [{ rel: 'approve', href: 'https://www.sandbox.paypal.com/approve' }] } };
        const { paypal, calls } = paypalWith([TOKEN, plan([trial('DAY', 7, 1), regular]), created], { RENEWAL: 'automatic' });
        const result = await paypal.createPayment(input({ amount: 0, setup: { trialDays: 7, providerPriceId: 'P-1' } }));
        expect(result.nextAction).toMatchObject({ type: 'redirect', subscription_id: 'I-SUB-2' });
        expect(calls[2].url.endsWith('/v1/billing/subscriptions')).toBe(true);
        expect(json(calls[2]).quantity).toBeUndefined();
    });
});

describe('2.1r: the seats of a per-seat price at the provider that renews it', () => {
    const subscription = { planCode: 'team', providerPriceId: 'P-1', interval: 'month' as const, quantity: 5 };
    const recurring = { interval: 'month' as const };
    const plan = (extra: Record<string, unknown> = {}) => ({ body: { id: 'P-1', status: 'ACTIVE', billing_cycles: [
        { tenure_type: 'REGULAR', sequence: 1, total_cycles: 0, frequency: { interval_unit: 'MONTH', interval_count: 1 } }], ...extra } });
    const created = { body: { id: 'I-SUB-3', links: [{ rel: 'approve', href: 'https://www.sandbox.paypal.com/approve' }] } };

    it('PayPal: they are the quantity of the subscription, as a text, when its plan takes one', async () => {
        const { paypal, calls } = paypalWith([TOKEN, plan({ quantity_supported: true }), created], { RENEWAL: 'automatic' });
        await paypal.createPayment(input({ amount: 3500, subscription, recurring }));
        expect(json(calls[2])).toMatchObject({ plan_id: 'P-1', quantity: '5' });
    });

    it('PayPal: a plan made without quantity_supported (false by default) is refused before anything is created; the online check says it too', async () => {
        for (const extra of [{}, { quantity_supported: false }]) {
            const { paypal, calls } = paypalWith([TOKEN, plan(extra)], { RENEWAL: 'automatic' });
            const error = await errorOf(paypal.createPayment(input({ amount: 3500, subscription, recurring })));
            expect(error.code).toBe('invalid_request');
            expect(error.message).toContain('quantity_supported true');
            expect(calls.some(call => call.url.endsWith('/v1/billing/subscriptions'))).toBe(false);
        }
        expect(await paypalWith([TOKEN, plan()]).paypal.trialCycleProblem('P-1', 0, true)).toMatch(/quantity_supported true/);
        expect(await paypalWith([TOKEN, plan({ quantity_supported: true })]).paypal.trialCycleProblem('P-1', 0, true)).toBeNull();
        expect(await paypalWith([TOKEN, plan()]).paypal.trialCycleProblem('P-1', 0)).toBeNull();
    });

    it('Stripe: they are the quantity of the line of Checkout in subscription mode, also in a free trial that saves the card', async () => {
        const session = { body: { id: 'cs_1', url: 'https://checkout.stripe.com/c/cs_1' } };
        const bought = stripeWith([session]);
        await bought.stripe.createPayment(input({ amount: 3500, subscription: { ...subscription, providerPriceId: 'price_team' } }));
        expect(form(bought.calls[0])).toMatchObject({ mode: 'subscription', 'line_items[0][price]': 'price_team', 'line_items[0][quantity]': '5' });

        const trial = stripeWith([session]);
        await trial.stripe.createPayment(input({ amount: 0, setup: { trialDays: 7, providerPriceId: 'price_team', quantity: 3 } }));
        expect(form(trial.calls[0])).toMatchObject({ mode: 'subscription', 'line_items[0][quantity]': '3', 'subscription_data[trial_period_days]': '7' });
    });

    it('Stripe: a one-time payment of the total is one line of that amount (never multiplied again)', async () => {
        const { stripe, calls } = stripeWith([{ body: { id: 'cs_2', url: 'https://checkout.stripe.com/c/cs_2' } }]);
        await stripe.createPayment(input({ amount: 3150, subscription: { ...subscription, providerPriceId: null } }));
        expect(form(calls[0])).toMatchObject({ mode: 'payment', 'line_items[0][quantity]': '1', 'line_items[0][price_data][unit_amount]': '3150' });
    });
});

describe('Tilopay: nothing public for the browser beyond the SDK token of its next action', () => {
    it('has no public_config (its SDK token comes in the next action)', () => {
        const tilopay = new TilopayProvider({ ENABLED: true, API_USER: 'u', API_PASSWORD: 'secret-pass', API_KEY: 'secret-key' }, { timeoutMs: 1000, fetchImpl: jest.fn() as any });
        expect((tilopay as any).publicConfig).toBeUndefined();
    });
});
