import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Job } from '@TenshiJS/entity/Job';
import { Payment } from '@TenshiJS/entity/Payment';
import { PaymentEvent } from '@TenshiJS/entity/PaymentEvent';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { UsageCounter } from '@TenshiJS/entity/UsageCounter';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    The checkout pages of the fake payment provider, end to end: the redirect, embedded and 3-D Secure screens, what each button leaves
    (the payment and the subscription the equivalent webhook leaves, because the button sends that webhook through the normal path),
    the token of the buttons, a payment that is no longer waiting, the fake provider off, and who may frame which page.
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const WHO = ['save', 'once', 'decline', 'cancel', 'tdsok', 'tdsfail', 'embedded', 'guard', 'twice'];
const RETURN = String(config.PAYMENTS.RETURN_URL);
const CANCEL = String(config.PAYMENTS.CANCEL_URL);

describeWithDb('e2e: the checkout of the fake provider (redirect, embedded, 3-D Secure, token, headers)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 4, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of WHO) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
        }
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        for (const who of WHO) tokens[who] = await login(emailOf(who), PASSWORD);
    });

    afterAll(async () => {
        await worker.stop(2000);
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const paymentIds = (await ds.getRepository(Payment).find({ where: { user_id: In(userIds) }, select: ['id'] })).map(p => p.id);
        if (paymentIds.length > 0) await ds.getRepository(PaymentEvent).delete({ payment_id: In(paymentIds) });
        await ds.getRepository(PaymentEvent).delete({ provider_event_id: Like('fake-checkout:%'), received_at: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await deleteBillingRecordsOf(ds, userIds);
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        await ds.getRepository(UsageCounter).delete({ owner_id: In(userIds) });
        await ds.getRepository(Job).delete({ created_date: MoreThanOrEqual(startedAt), type: In(['payments.process_event', 'billing.charge_renewal', 'webhook.deliver']) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const subscribe = (who: string, body: Record<string, unknown>) =>
        api().post('/me/subscription').set(as(who)).set('Idempotency-Key', newKey()).send({ plan_code: 'pro', provider: 'fake', ...body });
    const mySubscription = async (who: string) => (await api().get('/me/subscription').set(as(who))).body.data.subscription;
    const paymentRow = async (id: number) => (await Database.getInstance()).getRepository(Payment).findOneByOrFail({ id });
    const eventsOf = async (providerPaymentId: string) =>
        (await Database.getInstance()).getRepository(PaymentEvent).find({ where: { provider: 'fake', provider_event_id: `fake-checkout:${providerPaymentId}` } });

    /** Starts a payment with the flow and returns the payment row and the address the front end is told to open (next_action). */
    const start = async (who: string, flow: 'redirect' | 'embedded') => {
        const answer = await subscribe(who, { flow });
        expect(answer.status).toBe(200);
        const row = await paymentRow(answer.body.data.payment.id);
        const url = String(flow === 'redirect' ? answer.body.data.next_action.url : answer.body.data.next_action.iframe_url);
        return { row, path: new URL(url).pathname + new URL(url).search, url };
    };
    /** The token and the view in the form of a page. */
    const formOf = (html: string) => ({ token: /name="token" value="([0-9a-f]+)"/.exec(html)?.[1] ?? '', view: /name="view" value="([^"]+)"/.exec(html)?.[1] ?? '' });
    /** Presses [result] on the page of [path]: reads the page, then posts its form (like a browser). */
    const press = async (path: string, row: Payment, result: string, form?: { token: string; view: string }) => {
        const page = form ? null : await api().get(path);
        const sent = form ?? formOf(page!.text);
        return api().post(`/payments/fake/checkout/${row.provider_payment_id}/${result}`).type('form').send(sent);
    };

    it('the address next_action carries is a page of this backend, and it shows the amount, the reference and the warning', async () => {
        const { row, url, path } = await start('save', 'redirect');
        expect(url).toBe(`${String(config.COMPANY.BACKEND_HOST).replace(/\/+$/, '')}/payments/fake/checkout?payment=${row.provider_payment_id}&reference=${encodeURIComponent(row.reference)}`);
        const page = await api().get(path);
        expect(page.status).toBe(200);
        expect(page.headers['content-type']).toMatch(/text\/html/);
        expect(page.text).toContain('This is a test page: no money moves');
        expect(page.text).toContain('$7.00');
        expect(page.text).toContain(row.reference);
        for (const label of ['Pay and save the card', 'Pay once, without saving the card', 'Decline the card', 'Cancel and go back']) expect(page.text).toContain(`>${label}</button>`);
        // Nothing personal on it
        expect(page.text).not.toContain(emailOf('save'));
        expect(page.text).not.toContain('Ejemplo');
        // The page needs no API key and no JWT (a browser opens it)
        expect(page.headers['cache-control']).toBe('no-store');
    });

    it('"Pay and save the card" leaves the payment paid and the subscription active with a saved card, like the webhook of a saved method', async () => {
        const { row, path } = await start('save', 'redirect');
        const pressed = await press(path, row, 'pay_save');
        expect(pressed.status).toBe(303);
        expect(pressed.headers.location).toBe(`${RETURN}?payment=${row.reference}`);
        // The event went through the webhook path: stored once, then processed by the queue
        const stored = await eventsOf(row.provider_payment_id!);
        expect(stored).toHaveLength(1);
        expect(stored[0].type).toBe('payment.succeeded');
        await worker.runUntilIdle();
        expect((await eventsOf(row.provider_payment_id!))[0].status).toBe('processed');
        expect((await paymentRow(row.id)).status).toBe('succeeded');
        const sub = await mySubscription('save');
        expect(sub).toEqual(expect.objectContaining({ plan_code: 'pro', status: 'active', has_saved_payment_method: true, renews_automatically: true }));
        expect(sub.payment_method).toEqual({ type: 'card', brand: 'visa', last4: '4242', wallet: null, expired: false });
    });

    it('"Pay once" leaves a subscription without a saved method (paid by hand each period), and "Pay the next period" works from there, end to end', async () => {
        const { row, path } = await start('once', 'redirect');
        expect((await press(path, row, 'pay_once')).status).toBe(303);
        await worker.runUntilIdle();
        const sub = await mySubscription('once');
        expect(sub).toEqual(expect.objectContaining({ status: 'active', has_saved_payment_method: false, renews_automatically: false }));
        expect(sub.next_charge).toEqual(expect.objectContaining({ amount: 700, total: 700 }));

        // The next period, by hand: /renew starts a new payment, the same checkout page pays it
        const oldEnd = new Date(sub.current_period_end).getTime();
        const renewal = await api().post('/me/subscription/renew').set(as('once')).set('Idempotency-Key', newKey()).send({ provider: 'fake', flow: 'redirect' });
        expect(renewal.status).toBe(200);
        expect(renewal.body.data.payment).toEqual(expect.objectContaining({ purpose: 'renewal', status: 'pending', amount: 700 }));
        const second = await paymentRow(renewal.body.data.payment.id);
        const target = new URL(renewal.body.data.next_action.url);
        expect(target.pathname).toBe('/payments/fake/checkout');
        expect((await press(target.pathname + target.search, second, 'pay_once')).status).toBe(303);
        await worker.runUntilIdle();
        expect((await paymentRow(second.id)).status).toBe('succeeded');
        const after = await mySubscription('once');
        expect(new Date(after.current_period_end).getTime()).toBeGreaterThan(oldEnd + 27 * 24 * 3600 * 1000);
        expect(after.has_saved_payment_method).toBe(false);
    });

    it('"Decline" fails the payment (no subscription) and "Cancel" goes to the CANCEL_URL and sends nothing', async () => {
        const declined = await start('decline', 'redirect');
        const answer = await press(declined.path, declined.row, 'decline');
        expect(answer.status).toBe(303);
        expect(answer.headers.location).toBe(`${RETURN}?payment=${declined.row.reference}`);
        await worker.runUntilIdle();
        expect(await paymentRow(declined.row.id)).toEqual(expect.objectContaining({ status: 'failed', failure_reason: 'card_declined' }));
        expect(await mySubscription('decline')).toBeNull();

        const canceled = await start('cancel', 'redirect');
        const left = await press(canceled.path, canceled.row, 'cancel');
        expect(left.status).toBe(303);
        // The default CANCEL_URL already has a query (?canceled=1): the reference joins it with "&"
        expect(left.headers.location).toBe(`${CANCEL}${CANCEL.includes('?') ? '&' : '?'}payment=${canceled.row.reference}`);
        await worker.runUntilIdle();
        expect(await eventsOf(canceled.row.provider_payment_id!)).toEqual([]);
        expect((await paymentRow(canceled.row.id)).status).toBe('pending');
        expect(await mySubscription('cancel')).toBeNull();
    });

    it('3-D Secure: Approve pays and saves the card; Fail fails the payment', async () => {
        const approved = await subscribe('tdsok', { flow: 'direct', payment_method_token: FAKE_TOKENS.THREE_DS });
        expect(approved.body.data.payment.status).toBe('requires_action');
        const okUrl = new URL(approved.body.data.next_action.url);
        expect(okUrl.pathname).toBe('/payments/fake/checkout/3ds');
        const page = await api().get(okUrl.pathname + okUrl.search);
        expect(page.status).toBe(200);
        expect(page.text).toContain('>Approve</button>');
        expect(page.text).toContain('>Reject</button>');
        expect(page.text).not.toContain('>Pay once, without saving the card</button>');
        const okRow = await paymentRow(approved.body.data.payment.id);
        const ok = await press('', okRow, 'approve', formOf(page.text));
        expect(ok.status).toBe(303);
        expect(ok.headers.location).toBe(`${RETURN}?payment=${okRow.reference}`);
        await worker.runUntilIdle();
        expect((await paymentRow(okRow.id)).status).toBe('succeeded');
        expect(await mySubscription('tdsok')).toEqual(expect.objectContaining({ status: 'active', has_saved_payment_method: true }));

        const refused = await subscribe('tdsfail', { flow: 'direct', payment_method_token: FAKE_TOKENS.THREE_DS });
        const failRow = await paymentRow(refused.body.data.payment.id);
        const failUrl = new URL(refused.body.data.next_action.url);
        expect((await press(failUrl.pathname + failUrl.search, failRow, 'fail')).status).toBe(303);
        await worker.runUntilIdle();
        expect(await paymentRow(failRow.id)).toEqual(expect.objectContaining({ status: 'failed', failure_reason: 'authentication_failed' }));
        expect(await mySubscription('tdsfail')).toBeNull();
    });

    it('a payment that is no longer waiting cannot be paid again: the page says so, and the button answers 409', async () => {
        const { row, path } = await start('twice', 'redirect');
        const page = await api().get(path);
        const form = formOf(page.text);
        expect((await press(path, row, 'pay_once', form)).status).toBe(303);
        // A second click before the queue runs is the same event: nothing happens twice
        expect((await press(path, row, 'decline', form)).status).toBe(303);
        expect(await eventsOf(row.provider_payment_id!)).toHaveLength(1);
        await worker.runUntilIdle();
        expect((await paymentRow(row.id)).status).toBe('succeeded');

        const closed = await api().get(path);
        expect(closed.status).toBe(200);
        expect(closed.text).toContain('already closed');
        expect(closed.text).not.toContain('<button');
        expect((await press(path, row, 'decline', form)).status).toBe(409);
        expect((await paymentRow(row.id)).status).toBe('succeeded');
        expect(await eventsOf(row.provider_payment_id!)).toHaveLength(1);
    });

    it('the buttons need the token of their page: none or the token of another payment is a 403; an unknown payment is a 404', async () => {
        const one = await start('guard', 'redirect');
        const other = await start('guard', 'redirect');
        const otherForm = formOf((await api().get(other.path)).text);
        const post = (row: Payment, form: Record<string, string>, result = 'pay_once') =>
            api().post(`/payments/fake/checkout/${row.provider_payment_id}/${result}`).type('form').send(form);

        expect((await post(one.row, { view: 'checkout' })).status).toBe(403);
        expect((await post(one.row, { token: '', view: 'checkout' })).status).toBe(403);
        expect((await post(one.row, otherForm)).status).toBe(403);
        expect((await api().post(`/payments/fake/checkout/fake_pay_nobody/pay_once`).type('form').send(otherForm)).status).toBe(404);
        expect((await api().post(`/payments/fake/checkout/..%2Fx/pay_once`).type('form').send(otherForm)).status).toBe(404);
        expect(await eventsOf(one.row.provider_payment_id!)).toEqual([]);
        // A button that is not on the page, and a payment of another flow
        const form = formOf((await api().get(one.path)).text);
        expect((await post(one.row, form, 'approve')).status).toBe(400);
        expect((await post(one.row, form, 'nope')).status).toBe(400);
        expect((await api().get(`/payments/fake/checkout/3ds?payment=${one.row.provider_payment_id}`)).status).toBe(404);
        expect((await api().get('/payments/fake/checkout?payment=fake_pay_nobody')).status).toBe(404);
        expect((await api().get('/payments/fake/checkout')).status).toBe(404);
        expect((await paymentRow(one.row.id)).status).toBe('pending');
    });

    it('with the fake provider off every page and button answers 404 (and no event is stored)', async () => {
        const { row, path } = await start('guard', 'redirect');
        const form = formOf((await api().get(path)).text);
        config.PAYMENTS.PROVIDERS.FAKE.ENABLED = false;
        try {
            expect((await api().get(path)).status).toBe(404);
            expect((await api().get(`/payments/fake/checkout/embedded?payment=${row.provider_payment_id}`)).status).toBe(404);
            expect((await api().get(`/payments/fake/checkout/3ds?payment=${row.provider_payment_id}`)).status).toBe(404);
            expect((await api().post(`/payments/fake/checkout/${row.provider_payment_id}/pay_once`).type('form').send(form)).status).toBe(404);
            expect(await eventsOf(row.provider_payment_id!)).toEqual([]);
        } finally {
            config.PAYMENTS.PROVIDERS.FAKE.ENABLED = true;
        }
    });

    it('embedded: only this page may be framed, only by the allowed origins; after a button it tells the parent (never "*")', async () => {
        const { row, path } = await start('embedded', 'embedded');
        expect(path).toBe(`/payments/fake/checkout/embedded?payment=${row.provider_payment_id}`);
        const origins: string[] = config.SERVER.CORS.ALLOWED_ORIGINS;
        const front = new URL(String(config.COMPANY.FRONT_END_HOST)).origin;

        const embedded = await api().get(path);
        expect(embedded.status).toBe(200);
        const policy = String(embedded.headers['content-security-policy']);
        const ancestors = /frame-ancestors ([^;]*)/.exec(policy)?.[1] ?? '';
        expect(ancestors.split(' ')).toEqual(["'self'", ...origins]);
        expect(embedded.headers['x-frame-options']).toBeUndefined();
        expect(embedded.text).toContain('>Pay once, without saving the card</button>');

        // The others keep the headers of Helmet: only the same origin may frame them
        const other = await start('guard', 'redirect');
        for (const url of [other.path, `/payments/fake/checkout/3ds?payment=${other.row.provider_payment_id}`]) {
            const page = await api().get(url);
            const csp = String(page.headers['content-security-policy']);
            expect(/frame-ancestors ([^;]*)/.exec(csp)?.[1]).toBe("'self'");
            expect(page.headers['x-frame-options']).toBe('SAMEORIGIN');
            // The form may go back to the application: the redirect after the button is not blocked by form-action
            expect(/form-action ([^;]*)/.exec(csp)?.[1]).toContain(new URL(RETURN).origin);
        }

        const pressed = await press(path, row, 'pay_once');
        expect(pressed.status).toBe(200);
        expect(pressed.text).toContain('Payment sent');
        const nonce = /nonce="([^"]+)"/.exec(pressed.text)?.[1];
        expect(nonce).toBeTruthy();
        expect(String(pressed.headers['content-security-policy'])).toContain(`'nonce-${nonce}'`);
        expect(/frame-ancestors ([^;]*)/.exec(String(pressed.headers['content-security-policy']))?.[1]).toContain(front);
        expect(pressed.text).toContain(`"type":"tenshi:fake-payment","payment":"${row.provider_payment_id}","status":"succeeded"`);
        expect(pressed.text).toContain(`, ${JSON.stringify(front)});`);
        expect(pressed.text).not.toContain('"*"');
        await worker.runUntilIdle();
        expect((await paymentRow(row.id)).status).toBe('succeeded');
        expect((await mySubscription('embedded')).status).toBe('active');
    });
});
