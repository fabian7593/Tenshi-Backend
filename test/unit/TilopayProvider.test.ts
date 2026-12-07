import { TilopayProvider } from '@TenshiJS/payments/providers/TilopayProvider';
import { PaymentError } from '@TenshiJS/payments/PaymentErrors';
import { CreatePaymentInput } from '@TenshiJS/payments/PaymentTypes';

/*
    The Tilopay adapter against a fetch double, with the request and answer shapes of Tilopay's public
    documentation (login, processPayment, loginSdk, consult, processModification). Its webhooks cannot be
    verified (the OrderHash algorithm is not public): they only say which order to read again.
*/

const API = 'https://app.tilopay.com';
const SETTINGS = {
    ENABLED: true, API_USER: 'tilopay-user-fake', API_PASSWORD: 'tilopay-password-fake', API_KEY: 'TILO-KEY-FAKE', PLATFORM: 'tenshi-tests',
    BILL_TO_ADDRESS: 'Calle Ejemplo 1', BILL_TO_ADDRESS2: 'Apto 2', BILL_TO_CITY: 'San Jose', BILL_TO_STATE: 'CR-SJ', BILL_TO_ZIP: '10101',
    BILL_TO_COUNTRY: 'CR', BILL_TO_TELEPHONE: '88880000', BILL_TO_FIRST_NAME: 'Cliente', BILL_TO_LAST_NAME: 'Ejemplo',
};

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

const LOGIN = { body: { access_token: 'tilo-api-token', token_type: 'bearer', expires_in: 86400 } };

function provider(answers: Array<{ status?: number; body?: unknown; text?: string } | Error> = [], settings: Record<string, unknown> = SETTINGS, clock = { now: 5_000_000 }) {
    const fetch = fetchDouble(answers);
    const tilopay = new TilopayProvider({ ...settings } as any, { timeoutMs: 5000, fetchImpl: fetch.impl as any, now: () => clock.now });
    return { tilopay, calls: fetch.calls };
}

function input(extra: Partial<CreatePaymentInput> = {}): CreatePaymentInput {
    return {
        paymentId: 9, reference: 'PAY-TILO0001', amount: 700, currency: 'USD', flow: 'redirect', description: 'Pro plan',
        customer: { id: 'u1', email: 'ana@example.com', firstName: 'Ana', lastName: 'Ejemplo' },
        returnUrl: 'https://front.example.com/return', cancelUrl: 'https://front.example.com/cancel', idempotencyKey: 'idem-t-1', ...extra,
    };
}

const json = (call: Call) => JSON.parse(call.body ?? '{}');

async function errorOf(promise: Promise<unknown>): Promise<PaymentError> {
    const error = await promise.then(() => null, (failure) => failure);
    expect(error).toBeInstanceOf(PaymentError);
    return error;
}

describe('TilopayProvider: hosted payment page and SDK token', () => {
    it('declares redirect and embedded, refunds, and webhooks that must be confirmed with the API', () => {
        expect(provider().tilopay.capabilities()).toEqual({
            flows: ['redirect', 'embedded'], refunds: true, partialRefunds: true, subscriptions: false, recurringCharges: true, setupPaymentMethod: true, webhooks: 'confirm_by_api',
        });
    });

    it('logs in, then asks processPayment for the page with our reference as orderNumber', async () => {
        const { tilopay, calls } = provider([LOGIN, { body: { type: '100', html: 'Use url redirect', url: 'https://app.tilopay.com/payment/abc' } }]);
        expect(await tilopay.createPayment(input())).toEqual({
            providerPaymentId: 'PAY-TILO0001', status: 'pending', nextAction: { type: 'redirect', url: 'https://app.tilopay.com/payment/abc' },
        });
        expect(calls[0]).toMatchObject({ url: `${API}/api/v1/login`, method: 'POST' });
        expect(json(calls[0])).toEqual({ apiuser: 'tilopay-user-fake', password: 'tilopay-password-fake' });
        expect(calls[0].headers.Authorization).toBeUndefined();

        expect(calls[1].url).toBe(`${API}/api/v1/processPayment`);
        expect(calls[1].headers.Authorization).toBe('Bearer tilo-api-token');
        const body = json(calls[1]);
        expect(body).toMatchObject({
            redirect: 'https://front.example.com/return', key: 'TILO-KEY-FAKE', amount: '7.00', currency: 'USD', orderNumber: 'PAY-TILO0001',
            capture: '1', subscription: '0', platform: 'tenshi-tests', billToFirstName: 'Ana', billToLastName: 'Ejemplo', billToAddress: 'Calle Ejemplo 1',
            billToAddress2: 'Apto 2', billToCity: 'San Jose', billToState: 'CR-SJ', billToZipPostCode: '10101', billToCountry: 'CR',
            billToTelephone: '88880000', billToEmail: 'ana@example.com', token_version: 'v2',
        });
        expect(JSON.parse(Buffer.from(body.returnData, 'base64').toString('utf8'))).toEqual({ payment_id: 9, reference: 'PAY-TILO0001' });
    });

    it('uses the names of the settings when the account has none, and the default platform; keeps the token', async () => {
        const { tilopay, calls } = provider([LOGIN, { body: { type: '100', url: 'https://app.tilopay.com/p/1' } }, { body: { type: '100', url: 'https://app.tilopay.com/p/2' } }],
            { ...SETTINGS, PLATFORM: '', API_URL: 'https://tilopay.test/' });
        await tilopay.createPayment(input({ customer: { id: 'u1', email: 'ana@example.com' } }));
        await tilopay.createPayment(input());
        expect(calls.map(call => call.url)).toEqual(['https://tilopay.test/api/v1/login', 'https://tilopay.test/api/v1/processPayment', 'https://tilopay.test/api/v1/processPayment']);
        expect(json(calls[1])).toMatchObject({ billToFirstName: 'Cliente', billToLastName: 'Ejemplo', platform: 'tenshi' });
    });

    it('logs in again when the token is about to expire (a default life when Tilopay gives none)', async () => {
        const clock = { now: 5_000_000 };
        const consult = { body: { type: '200', response: [] } };
        const { tilopay, calls } = provider([{ body: { access_token: 'T1' } }, consult, { body: { access_token: 'T2', expires_in: 120 } }, consult], SETTINGS, clock);
        await tilopay.retrievePayment('PAY-1', 'PAY-1');
        clock.now += 241_000;
        await tilopay.retrievePayment('PAY-1', 'PAY-1');
        expect(calls.map(call => call.url.replace(API, ''))).toEqual(['/api/v1/login', '/api/v1/consult', '/api/v1/login', '/api/v1/consult']);
        expect(calls[3].headers.Authorization).toBe('Bearer T2');
    });

    it('refuses without email, other flows, a login without token and an answer without page', async () => {
        const none = provider();
        expect((await errorOf(none.tilopay.createPayment(input({ customer: { id: 'u1', email: null } })))).code).toBe('invalid_request');
        expect((await errorOf(none.tilopay.createPayment(input({ flow: 'direct' })))).code).toBe('flow_not_supported');
        expect((await errorOf(none.tilopay.createPayment(input({ flow: 'manual' })))).code).toBe('flow_not_supported');
        expect(none.calls).toHaveLength(0);

        const noToken = await errorOf(provider([{ body: { error: 'Unauthorized' } }]).tilopay.createPayment(input()));
        expect(noToken.message).toContain('no API token');
        expect(noToken.message).not.toContain('tilopay-password-fake');

        const refused = await errorOf(provider([LOGIN, { body: { type: '300', message: 'Invalid currency' } }]).tilopay.createPayment(input()));
        expect(refused.code).toBe('provider_error');
        expect(refused.message).toContain('type 300');
        expect((await errorOf(provider([LOGIN, { body: { type: '100' } }]).tilopay.createPayment(input()))).code).toBe('provider_error');
        expect((await errorOf(provider([LOGIN, { body: {} }]).tilopay.createPayment(input()))).message).toContain('type ?');
        // An error status of the API (the docs list 300, 400, 402, 403 with { type, message })
        const forbidden = await errorOf(provider([LOGIN, { status: 403, body: { type: '403', message: 'Forbidden' } }]).tilopay.createPayment(input()));
        expect(forbidden.message).toContain('403');
        expect(forbidden.message).not.toContain('TILO-KEY-FAKE');
    });

    it('embedded: a token of loginSdk for Tilopay.Init() in the browser', async () => {
        const { tilopay, calls } = provider([{ body: { access_token: 'sdk-token-1', token_type: 'bearer', expires_in: '3600' } }]);
        expect(await tilopay.createPayment(input({ flow: 'embedded' }))).toEqual({
            providerPaymentId: 'PAY-TILO0001', status: 'pending',
            nextAction: { type: 'embedded', provider: 'tilopay', sdk_token: 'sdk-token-1', expires_in: 3600 },
        });
        expect(calls[0].url).toBe(`${API}/api/v1/loginSdk`);
        expect(json(calls[0])).toEqual({ apiuser: 'tilopay-user-fake', password: 'tilopay-password-fake', key: 'TILO-KEY-FAKE' });
        expect(calls[0].headers.Authorization).toBeUndefined();

        const noLife = provider([{ body: { access_token: 'sdk-token-2', expires_in: 'later' } }]);
        expect((await noLife.tilopay.createPayment(input({ flow: 'embedded' }))).nextAction).toMatchObject({ expires_in: null });
        expect((await errorOf(provider([{ body: {} }]).tilopay.createPayment(input({ flow: 'embedded' })))).code).toBe('provider_error');
    });
});

describe('TilopayProvider: consult, refunds and webhooks as hints', () => {
    const consult = (response: unknown) => [LOGIN, { body: { type: '200', message: '', response } }];

    it('consult: code "1" is paid, other codes are declined, no rows is still pending', async () => {
        const paid = provider(consult([{ orderNumber: 'PAY-TILO0001', amount: '7.00', currency: 'usd', code: '1', response: 'Transaccion aprobada' }]));
        expect(await paid.tilopay.retrievePayment('PAY-TILO0001', 'PAY-TILO0001')).toEqual({ status: 'succeeded', amount: 700, currency: 'USD' });
        expect(paid.calls[1]).toMatchObject({ url: `${API}/api/v1/consult` });
        expect(paid.calls[1].headers.Authorization).toBe('Bearer tilo-api-token');
        expect(json(paid.calls[1])).toEqual({ key: 'TILO-KEY-FAKE', orderNumber: 'PAY-TILO0001' });

        const declinedThenPaid = provider(consult([{ code: '2', response: 'Declinada' }, { code: 1, amount: 7, currency: 'USD' }]));
        expect(await declinedThenPaid.tilopay.confirmPayment('x', 'PAY-TILO0001')).toEqual({ status: 'succeeded', amount: 700, currency: 'USD' });

        expect(await provider(consult([{ code: '1', amount: 'abc', currency: 'USD' }])).tilopay.retrievePayment('x', 'PAY-1'))
            .toEqual({ status: 'succeeded', amount: null, currency: 'USD' });
        expect(await provider(consult([{ code: '1', amount: '7.00' }])).tilopay.retrievePayment('x', 'PAY-1'))
            .toEqual({ status: 'succeeded', amount: null, currency: null });
        expect(await provider(consult([{ code: '5', response: 'Fondos insuficientes' }])).tilopay.retrievePayment('x', 'PAY-1'))
            .toEqual({ status: 'failed', failureReason: 'Fondos insuficientes' });
        expect(await provider(consult([{ code: '7', description: 'Tarjeta vencida' }])).tilopay.retrievePayment('x', 'PAY-1'))
            .toEqual({ status: 'failed', failureReason: 'Tarjeta vencida' });
        expect(await provider(consult([{ code: '9' }])).tilopay.retrievePayment('x', 'PAY-1')).toEqual({ status: 'failed', failureReason: 'code_9' });
        expect(await provider(consult([{}])).tilopay.retrievePayment('x', 'PAY-1')).toEqual({ status: 'failed', failureReason: 'code_unknown' });
        expect(await provider(consult([])).tilopay.retrievePayment('x', 'PAY-1')).toEqual({ status: 'pending' });
        expect(await provider([LOGIN, { body: { type: '404', message: 'Not found' } }]).tilopay.retrievePayment('x', 'PAY-1')).toEqual({ status: 'pending' });
    });

    it('cancel calls nobody (an unpaid page just expires)', async () => {
        const { tilopay, calls } = provider();
        await tilopay.cancelPayment();
        expect(calls).toHaveLength(0);
    });

    const refundInput = (extra: Record<string, unknown> = {}) => ({
        providerPaymentId: 'PAY-TILO0001', amount: 250, currency: 'USD', full: false, reason: null, idempotencyKey: 'refund-t-1', reference: 'PAY-TILO0001', ...extra,
    });

    it('refunds with processModification type 2; ReasonCode 1101 is approved', async () => {
        const { tilopay, calls } = provider([LOGIN, { body: { type: '100', transactionId: 991, ReasonCode: '1101', ReasonCodeDescription: 'Approved' } },
            { body: { type: '100', transactionId: 992, ReasonCode: '3', ReasonCodeDescription: 'Invalid Retrieval reference number' } },
            { body: { type: '300', message: 'Order not found' } }, { body: {} }]);
        expect(await tilopay.refund(refundInput())).toEqual({ providerRefundId: '991', status: 'succeeded' });
        expect(calls[1].url).toBe(`${API}/api/v1/processModification`);
        expect(json(calls[1])).toEqual({ orderNumber: 'PAY-TILO0001', type: '2', amount: '2.50', key: 'TILO-KEY-FAKE' });
        expect(await tilopay.refund(refundInput())).toEqual({ providerRefundId: '992', status: 'failed', failureReason: 'Invalid Retrieval reference number' });
        expect(await tilopay.refund(refundInput())).toEqual({ providerRefundId: null, status: 'failed', failureReason: 'Order not found' });
        expect(await tilopay.refund(refundInput())).toEqual({ providerRefundId: null, status: 'failed', failureReason: 'type_unknown' });
    });

    it('a webhook (JSON or form) only names the order to read again', async () => {
        const { tilopay, calls } = provider();
        expect(await tilopay.parseWebhook({ rawBody: Buffer.from(JSON.stringify({ orderNumber: 'PAY-TILO0001', code: '1', tpt: '555' })), headers: {} })).toEqual([{
            eventId: 'tilopay:PAY-TILO0001:1:555', type: 'tilopay.notification', kind: 'payment', status: null,
            reference: 'PAY-TILO0001', providerPaymentId: 'PAY-TILO0001', needsConfirmation: true,
        }]);
        expect((await tilopay.parseWebhook({ rawBody: Buffer.from('order=PAY-TILO0002&code=&tilopay-transaction=77'), headers: {} }))[0])
            .toMatchObject({ eventId: 'tilopay:PAY-TILO0002:x:77', reference: 'PAY-TILO0002' });
        expect((await tilopay.parseWebhook({ rawBody: Buffer.from(JSON.stringify({ OrderNumber: 'PAY-3' })), headers: {} }))[0].eventId).toBe('tilopay:PAY-3:x:');
        // JSON that is not an object is read as a form (and has no order)
        expect((await errorOf(tilopay.parseWebhook({ rawBody: Buffer.from('42'), headers: {} }))).code).toBe('invalid_request');
        expect((await errorOf(tilopay.parseWebhook({ rawBody: Buffer.from(JSON.stringify({ code: '1' })), headers: {} }))).code).toBe('invalid_request');
        expect(calls).toHaveLength(0);
    });
});

describe('TilopayProvider: the card on file (tokenize, charge, renew, remove)', () => {
    const SETUP = { amount: 0, currency: 'USD', reference: 'PAY-TILO0002', paymentId: 10, customer: { id: 'u1', email: 'ana@example.com' } };
    const returned = (params: Record<string, string>, extra: Record<string, unknown> = {}) => ({ ...SETUP, ...extra, params });

    const TRIAL = { trialDays: 14, providerPriceId: null };
    it('a recurring price or a trial card goes to processTokenize and charges nothing there', async () => {
        for (const extra of [{ recurring: { interval: 'month' as const } }, { setup: TRIAL }] as Array<Partial<CreatePaymentInput>>) {
            const { tilopay, calls } = provider([LOGIN, { body: { type: '100', url: 'https://app.tilopay.com/tokenize/abc' } }]);
            expect(await tilopay.createPayment(input(extra))).toEqual({
                providerPaymentId: 'PAY-TILO0001', status: 'pending', nextAction: { type: 'redirect', url: 'https://app.tilopay.com/tokenize/abc' },
            });
            expect(calls[1].url).toBe(`${API}/api/v1/processTokenize`);
            expect(json(calls[1])).toEqual({
                redirect: 'https://front.example.com/return', key: 'TILO-KEY-FAKE', email: 'ana@example.com', language: 'es', firstname: 'Ana', lastname: 'Ejemplo', token_version: 'v2',
            });
            expect(calls).toHaveLength(2);
        }
        // A one-off payment keeps its own page and the language is a setting
        const { tilopay, calls } = provider([LOGIN, { body: { type: '100', url: 'https://app.tilopay.com/tokenize/abc' } }], { ...SETTINGS, LANGUAGE: 'EN' });
        await tilopay.createPayment(input({ recurring: { interval: 'year' } }));
        expect(json(calls[1]).language).toBe('en');
        // No answer with a page, and no email, are errors
        expect((await errorOf(provider([LOGIN, { body: { type: '300' } }]).tilopay.createPayment(input({ setup: TRIAL })))).code).toBe('provider_error');
        expect((await errorOf(provider().tilopay.createPayment(input({ setup: TRIAL, customer: { id: 'u1', email: '' } })))).code).toBe('invalid_request');
    });

    it('the return of the page with no amount saves the card without charging: only the token, the email and the brand and last 4 digits are kept', async () => {
        const { tilopay, calls } = provider([]);
        expect(await tilopay.completeSetupReturn(returned({ token: 'tok-1', code: '1', brand: 'VISA', crd: '**** **** **** 4242' }))).toEqual({
            status: 'succeeded', paymentMethodRef: 'tok-1|ana@example.com', paymentMethod: { brand: 'VISA', last4: '4242' },
        });
        expect(calls).toHaveLength(0);
        // Not the code of an approved card: failed; no token yet: still pending
        expect(await tilopay.completeSetupReturn(returned({ token: 'tok-1', code: '2' }))).toEqual({ status: 'failed', failureReason: 'tokenize_code_2' });
        expect(await tilopay.completeSetupReturn(returned({}))).toEqual({ status: 'pending' });
        // A token without a card summary has no payment method to show
        expect((await tilopay.completeSetupReturn(returned({ token: 'tok-2', code: '1' }))).paymentMethod).toBeNull();
    });

    it('the return with an amount charges the saved card at once (processRecurrentPayment): approved, declined, or no answer', async () => {
        const approved = provider([LOGIN, { body: { type: '200', response: '1' } }]);
        expect(await approved.tilopay.completeSetupReturn(returned({ token: 'tok-1', code: '1' }, { amount: 700 }))).toEqual({
            status: 'succeeded', paymentMethodRef: 'tok-1|ana@example.com', paymentMethod: null,
        });
        expect(approved.calls[1].url).toBe(`${API}/api/v1/processRecurrentPayment`);
        expect(json(approved.calls[1])).toEqual({
            key: 'TILO-KEY-FAKE', amount: '7.00', currency: 'USD', orderNumber: 'PAY-TILO0002', capture: '1', email: 'ana@example.com', card: 'tok-1',
        });

        const declined = provider([LOGIN, { body: { type: '200', response: '0', description: 'Insufficient funds' } }]);
        expect(await declined.tilopay.completeSetupReturn(returned({ token: 'tok-1', code: '1' }, { amount: 700 }))).toEqual({
            status: 'failed', failureReason: 'Insufficient funds', paymentMethodRef: 'tok-1|ana@example.com', paymentMethod: null,
        });

        // The answer is lost: it cannot be told whether it charged, so it is "unknown" (the card is kept; it is never charged again by us)
        const lost = provider([LOGIN, new Error('socket hang up')]);
        expect(await lost.tilopay.completeSetupReturn(returned({ token: 'tok-1', code: '1' }, { amount: 700 }))).toEqual(
            expect.objectContaining({ status: 'unknown', paymentMethodRef: 'tok-1|ana@example.com' }));
        // An answer that is not the documented one is not a clear refusal either
        const odd = provider([LOGIN, { body: { type: '300' } }]);
        expect((await odd.tilopay.completeSetupReturn(returned({ token: 'tok-1', code: '1' }, { amount: 700 }))).status).toBe('unknown');
    });

    it('a renewal charges the card on file with the reference as order number; a decline is a failed payment; a lost answer is thrown for the "unknown" path', async () => {
        const charge = { ...input({ flow: 'direct' }), paymentMethodRef: 'tok-1|ana@example.com' };
        const ok = provider([LOGIN, { body: { type: '200', response: '1' } }]);
        expect(await ok.tilopay.chargeRecurring(charge)).toEqual({
            providerPaymentId: 'PAY-TILO0001', status: 'succeeded', nextAction: { type: 'none' }, paymentMethodRef: 'tok-1|ana@example.com',
        });
        expect(json(ok.calls[1])).toMatchObject({ card: 'tok-1', email: 'ana@example.com', orderNumber: 'PAY-TILO0001', amount: '7.00' });
        const no = provider([LOGIN, { body: { type: '200', response: '0', description: 'Card expired' } }]);
        expect(await no.tilopay.chargeRecurring(charge)).toEqual({ providerPaymentId: 'PAY-TILO0001', status: 'failed', nextAction: { type: 'none' }, failureReason: 'Card expired' });
        const lost = provider([LOGIN, new Error('timeout')]);
        await expect(lost.tilopay.chargeRecurring(charge)).rejects.toBeDefined();
        // A saved reference that is not "<token>|<email>" is refused before anything is sent
        const bad = provider([]);
        expect((await errorOf(bad.tilopay.chargeRecurring({ ...charge, paymentMethodRef: 'just-a-token' }))).code).toBe('invalid_request');
        expect(bad.calls).toHaveLength(0);
    });

    it('removing the card calls card-remove with the token and the email, and a bad reference sends nothing', async () => {
        const { tilopay, calls } = provider([LOGIN, { body: { type: '200' } }]);
        await tilopay.removePaymentMethod('tok-1|ana@example.com');
        expect(calls[1].url).toBe(`${API}/api/v1/user/card-remove`);
        expect(json(calls[1])).toEqual({ key: 'TILO-KEY-FAKE', email: 'ana@example.com', token: 'tok-1' });
        const none = provider([]);
        expect((await errorOf(none.tilopay.removePaymentMethod('nope'))).code).toBe('invalid_request');
        expect(none.calls).toHaveLength(0);
    });
});