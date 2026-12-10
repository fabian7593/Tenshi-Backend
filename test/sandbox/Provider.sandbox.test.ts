import http from 'http';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { missingProviderKeys } from '@TenshiJS/payments/PaymentConfig';
import { PaymentProviderFactory } from '@TenshiJS/payments/PaymentProviderFactory';
import { IPaymentProvider } from '@TenshiJS/payments/providers/IPaymentProvider';
import { CreatePaymentInput, PaymentMethodSummary, WebhookRequest } from '@TenshiJS/payments/PaymentTypes';

/*
    The sandbox test of ONE payment provider (TENSHI_SANDBOX_PROVIDER = stripe | paypal | tilopay), against its real test environment.
    It is off by default: `npm run test:sandbox -- --provider=stripe` turns it on (see docs/en/PAYMENTS-SANDBOX.md).

    What it goes through, in order (each step uses what the one before left):
      1. a payment (Stripe: a test card token; PayPal and Tilopay: a person does the browser step, the test waits);
      2. the real webhook (a local server listens; a tunnel points the provider's webhook to it);
      3. the brand and the last 4 digits of the card (or the wallet of PayPal);
      4. a partial refund;
      5. pause and resume of a subscription the provider renews (Stripe, PayPal);
      6. a change of plan (Stripe: the item is re-priced with a second price of the same interval; PayPal: the subscription is ended,
         and ending one already over is a success; Tilopay: a charge of the saved card).
    A step that needs a value the file does not have (a Stripe price, a PayPal plan) is reported and skipped, never faked.
*/

const name = String(process.env.TENSHI_SANDBOX_PROVIDER ?? '').toLowerCase();
const PROVIDERS = ['stripe', 'paypal', 'tilopay'];
const env = (key: string, fallback = ''): string => String(process.env[key] ?? fallback).trim();
const WAIT_MS = Math.max(10, Number(env('TENSHI_SANDBOX_WAIT_SECONDS', '300'))) * 1000;
const PORT = Number(env('TENSHI_SANDBOX_PORT', '3920'));
const CURRENCY = env('TENSHI_SANDBOX_CURRENCY', 'USD').toUpperCase();
const AMOUNT = Number(env('TENSHI_SANDBOX_AMOUNT', '1000'));
const BASE = `http://127.0.0.1:${PORT}`;
const say = (text: string) => process.stdout.write(`[sandbox ${name}] ${text}\n`);

const describeSandbox = PROVIDERS.includes(name) ? describe : describe.skip;

async function waitFor<T>(what: string, read: () => Promise<T | null | undefined> | T | null | undefined, ms = WAIT_MS): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = await read();
        if (value !== null && value !== undefined) return value;
        if (Date.now() > end) throw new Error(`Timed out waiting for ${what} (${Math.round(ms / 1000)} s)`);
        await new Promise(resolve => setTimeout(resolve, 2000));
    }
}

describeSandbox(`sandbox: ${name}`, () => {
    let provider: IPaymentProvider;
    let server: http.Server;
    const webhooks: Array<{ path: string; request: WebhookRequest }> = [];
    const returns: Array<Record<string, string>> = [];
    const run = `sbx${Date.now().toString(36)}`;
    const customer = { id: run, email: env('TENSHI_SANDBOX_EMAIL', 'sandbox@example.com'), firstName: 'Sandbox', lastName: 'Test' };
    let paymentId = 0;
    const state: { providerPaymentId: string | null; reference: string; method: PaymentMethodSummary | null; savedRef: string | null; subscriptionId: string | null } =
        { providerPaymentId: null, reference: `PAY-${run}`, method: null, savedRef: null, subscriptionId: null };

    const input = (overrides: Partial<CreatePaymentInput> = {}): CreatePaymentInput => {
        paymentId += 1;
        return { paymentId: 900000 + paymentId, reference: state.reference, amount: AMOUNT, currency: CURRENCY, flow: 'direct',
                 description: 'Tenshi sandbox test', customer, returnUrl: `${BASE}/return`, cancelUrl: `${BASE}/cancel`,
                 idempotencyKey: `payment:${run}:${paymentId}`, ...overrides };
    };

    beforeAll(async () => {
        const upper = name.toUpperCase();
        const config = ConfigManager.getInstance().getConfig();
        const settings = { ...(config.PAYMENTS.PROVIDERS[upper] ?? {}), ENABLED: true } as any;
        const missing = missingProviderKeys(upper, settings);
        if (missing.length > 0) throw new Error(`Keys missing: ${missing.join('; ')}`);
        provider = PaymentProviderFactory.create({ name, settings, timeoutMs: Number(config.PAYMENTS.TIMEOUT_MS) || 15000 });
        server = http.createServer((req, res) => {
            const chunks: Buffer[] = [];
            req.on('data', chunk => chunks.push(chunk));
            req.on('end', () => {
                const url = new URL(req.url ?? '/', BASE);
                if (req.method === 'POST') {
                    webhooks.push({ path: url.pathname, request: { rawBody: Buffer.concat(chunks), headers: req.headers as Record<string, string> } });
                } else if (url.pathname === '/return') {
                    returns.push(Object.fromEntries(url.searchParams.entries()));
                }
                res.statusCode = 200;
                res.end('ok');
            });
        });
        await new Promise<void>(resolve => server.listen(PORT, '127.0.0.1', resolve));
        say(`listening on ${BASE} (point the provider's webhook here with a tunnel: POST /webhook)`);
    });

    afterAll(async () => {
        if (server) await new Promise(resolve => server.close(resolve));
    });

    it('1. a payment', async () => {
        if (name === 'stripe') {
            const result = await provider.createPayment(input({ paymentMethodToken: env('TENSHI_SANDBOX_STRIPE_PAYMENT_METHOD', 'pm_card_visa') }));
            expect(result.status).toBe('succeeded');
            state.providerPaymentId = result.providerPaymentId;
            state.method = result.paymentMethod ?? null;
        } else if (name === 'paypal') {
            const result = await provider.createPayment(input({ flow: 'redirect' }));
            expect(result.nextAction.type).toBe('redirect');
            say(`OPEN THIS URL and approve with a sandbox buyer account: ${(result.nextAction as any).url}`);
            state.providerPaymentId = result.providerPaymentId;
            const done = await waitFor('the approval of the PayPal order', async () => {
                const read = await provider.confirmPayment(result.providerPaymentId as string, state.reference).catch(() => null);
                return read && read.status === 'succeeded' ? read : null;
            });
            state.method = done.paymentMethod ?? null;
        } else {
            const result = await provider.createPayment(input({ flow: 'redirect', recurring: { interval: 'month' } }));
            expect(result.nextAction.type).toMatch(/redirect|embedded/);
            say(`OPEN THIS URL and pay with a Tilopay test card: ${(result.nextAction as any).url ?? '(embedded: use the SDK token)'}`);
            const params = await waitFor('the return of the Tilopay page', () => returns[0] ?? null);
            const done = await provider.completeSetupReturn!({ paymentId: 900000, reference: state.reference, amount: AMOUNT, currency: CURRENCY, customer, params });
            expect(done.status).toBe('succeeded');
            state.providerPaymentId = result.providerPaymentId;
            state.savedRef = done.paymentMethodRef ?? null;
            state.method = done.paymentMethod ?? null;
        }
    });

    it('2. the real webhook arrives and is authentic', async () => {
        const events = await waitFor('a webhook from the provider (is the tunnel up and the webhook URL set?)', async () => {
            for (const hook of webhooks) {
                const parsed = await provider.parseWebhook(hook.request).catch(() => []);
                if (parsed.length > 0) return parsed;
            }
            return null;
        });
        expect(events.length).toBeGreaterThan(0);
        expect(events.every(event => typeof event.eventId === 'string' && event.eventId !== '')).toBe(true);
    });

    it('3. the brand and the last 4 digits (or the wallet)', async () => {
        const read = await provider.retrievePayment(state.providerPaymentId as string, state.reference);
        const method = read.paymentMethod ?? state.method;
        say(`payment method: ${JSON.stringify(method)}`);
        expect(method).not.toBeNull();
        if (method!.type === 'wallet') expect(method!.last4).toBeNull();
        else expect(String(method!.last4)).toMatch(/^\d{4}$/);
        expect(String(method!.brand ?? '')).not.toBe('');
    });

    it('4. a partial refund', async () => {
        const refund = await provider.refund({ providerPaymentId: state.providerPaymentId as string, amount: Math.floor(AMOUNT / 2), currency: CURRENCY, full: false,
                                               reason: 'sandbox test', idempotencyKey: `refund:${run}`, reference: state.reference });
        expect(['succeeded', 'pending']).toContain(refund.status);
    });

    it('5. pause and resume of a subscription the provider renews', async () => {
        if (!provider.pauseRecurring) { say('SKIPPED: this provider has no subscription that it renews by itself (Tenshi charges)'); return; }
        const planId = name === 'stripe' ? env('TENSHI_SANDBOX_STRIPE_PRICE_ID') : env('TENSHI_SANDBOX_PAYPAL_PLAN_ID');
        if (planId === '') { say(`SKIPPED: set TENSHI_SANDBOX_${name.toUpperCase()}_${name === 'stripe' ? 'PRICE' : 'PLAN'}_ID to a test ${name === 'stripe' ? 'price' : 'plan'}`); return; }
        const subscription = { planCode: 'sandbox', providerPriceId: planId, interval: 'month' as const };
        const result = await provider.createPayment(input(name === 'stripe'
            ? { flow: 'direct', paymentMethodToken: env('TENSHI_SANDBOX_STRIPE_PAYMENT_METHOD', 'pm_card_visa'), subscription, recurring: { interval: 'month' } }
            : { flow: 'redirect', subscription, recurring: { interval: 'month' } }));
        if (name === 'paypal') {
            say(`OPEN THIS URL and approve the subscription: ${(result.nextAction as any).url}`);
            state.subscriptionId = (result.nextAction as any).subscription_id ?? result.providerSubscriptionId ?? null;
            await waitFor('the approval of the PayPal subscription', async () => {
                const read = await provider.retrievePayment(result.providerPaymentId as string, state.reference).catch(() => null);
                return read && read.status === 'succeeded' ? read : null;
            });
        } else {
            state.subscriptionId = result.providerSubscriptionId ?? null;
        }
        expect(state.subscriptionId).toBeTruthy();
        await provider.pauseRecurring(state.subscriptionId as string);
        await provider.pauseRecurring(state.subscriptionId as string); // idempotent
        const resumed = await provider.resumeRecurring!(state.subscriptionId as string, { nextBillingAt: new Date(Date.now() + 30 * 86_400_000) });
        say(`resume answered: ${resumed.outcome} (Stripe: resumed; PayPal: ended)`);
        expect(resumed.outcome).toBe(name === 'stripe' ? 'resumed' : 'ended');
    });

    it('6. a change of plan', async () => {
        if (name === 'tilopay') {
            if (!state.savedRef) throw new Error('No saved card from step 1');
            const charge = await provider.chargeRecurring!({ ...input({ flow: 'direct', offSession: true }), paymentMethodRef: state.savedRef });
            expect(['succeeded', 'unknown']).toContain(charge.status);
            return;
        }
        if (!state.subscriptionId) { say('SKIPPED: needs the subscription of step 5'); return; }
        if (name === 'stripe') {
            // Stripe re-prices in place when the second price renews like the first (same interval); otherwise it ends the subscription
            const second = env('TENSHI_SANDBOX_STRIPE_PRICE_ID_2');
            if (second === '') { say('SKIPPED: needs TENSHI_SANDBOX_STRIPE_PRICE_ID_2 (a monthly price, like the first)'); return; }
            const changed = await provider.changeRecurringPlan!({ providerSubscriptionId: state.subscriptionId, providerPlanId: second, quantity: 1, when: 'next_cycle',
                interval: { unit: 'month', count: 1 }, nextBillingAt: null, returnUrl: `${BASE}/return`, cancelUrl: `${BASE}/cancel` });
            say(`Stripe answered ended=${changed.ended} (expected false: the item now has ${second}; look at the subscription in the dashboard)`);
            expect(changed.ended).toBe(false);
            return;
        }
        // PayPal: every change of plan ends its subscription (Tenshi renews by hand from then on). Step 5 already ended it, so this
        // also proves that ending one already over at PayPal is a success (PayPal refuses the second cancel; the provider reads it)
        const ended = await provider.changeRecurringPlan!({ providerSubscriptionId: state.subscriptionId, providerPlanId: null, quantity: 1, when: 'next_cycle',
            interval: { unit: 'month', count: 1 }, nextBillingAt: null, returnUrl: `${BASE}/return`, cancelUrl: `${BASE}/cancel` });
        say('PayPal answered ended=true: the subscription shows CANCELLED in the dashboard');
        expect(ended).toEqual({ approvalUrl: null, ended: true });
    });
});
