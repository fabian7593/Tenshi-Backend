import ConfigManager from '@TenshiJS/config/ConfigManager';
import { eventBus } from '@TenshiJS/events/EventBus';
import { paymentServices } from '@TenshiJS/payments';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { backupChargedNotice } from '@TenshiJS/builtin/notification/subscribers/BillingNotices';
import { describeWithDb, newRunId } from '../support/testEnv';
import { CARD, DAY, MoneyWorld, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end (2.1x), in multi-tenant mode: the saved payment methods of a company.
      - adding one only through the provider (the fake one sends the person back with its token), the first one principal, the card of a
        checkout too, one backup, the 409s, removing, and the same Idempotency-Key answering the same method;
      - a renewal declined on the principal is paid by the backup, once, with the event and the notice;
      - an invoice Stripe could not charge is paid with the backup, once;
      - the card a Stripe checkout leaves to its subscription, and the one a renewal was charged to, are saved methods (once each);
      - a purchase of credits shows its payment in the history, and the receipt only to who may read it.
    Stripe lives in memory (test/support/moneyWorld.ts). It only removes the rows it created.
*/

useMoneyWorldMode();
ConfigManager.getInstance().getConfig().MODULES.credits = true;
const run = newRunId();

describeWithDb('e2e: saved payment methods (principal and backup), the backup that pays, and the payment of a credit purchase', () => {
    let world: MoneyWorld;
    const PEOPLE = ['adds', 'renews', 'stripe', 'credits', 'member', 'subscriber'];
    const charged: any[] = [];

    beforeAll(async () => {
        world = await createMoneyWorld(run, PEOPLE);
        eventBus.on('payment_method.backup_charged', (event: any) => { if (Object.values(world.orgs).includes(event.ownerId)) charged.push(event); },
            { name: `test:${run}:backup` });
    });
    afterAll(async () => {
        eventBus.off('payment_method.backup_charged', `test:${run}:backup`);
        await world.sql('DELETE FROM payment_events WHERE provider_event_id LIKE ?', [`tenshi-backup:in_${run}%`]);
        await world.sql('DELETE FROM credit_ledger WHERE wallet_id IN (SELECT id FROM credit_wallets WHERE owner_id IN (?))', [Object.values(world.orgs)]);
        await world.sql('DELETE FROM credit_lots WHERE wallet_id IN (SELECT id FROM credit_wallets WHERE owner_id IN (?))', [Object.values(world.orgs)]);
        await world.sql('DELETE FROM credit_reservations WHERE wallet_id IN (SELECT id FROM credit_wallets WHERE owner_id IN (?))', [Object.values(world.orgs)]);
        await world.sql('DELETE FROM credit_wallets WHERE owner_id IN (?)', [Object.values(world.orgs)]);
        await world.sql('DELETE FROM credit_packs WHERE name LIKE ?', [`% ${run}`]);
        await world.close();
    });

    const list = (who: string) => world.api().get('/me/payment_methods').set(world.as(who));
    const start = (who: string, body: Record<string, unknown> = { provider: 'fake' }, key?: string) => world.post('/me/payment_methods', who, body, key);
    const confirm = (who: string, id: number, query: Record<string, string>) =>
        world.api().post(`/me/payment_methods/${id}/confirm`).set(world.as(who)).send({ return: query });
    const role = (who: string, id: number, value: unknown) => world.api().patch(`/me/payment_methods/${id}`).set(world.as(who)).send({ role: value });
    const remove = (who: string, id: number) => world.api().delete(`/me/payment_methods/${id}`).set(world.as(who));
    /** Adds a card with the fake provider: its page sends the person back with [token] */
    const add = async (who: string, token: string, extra: Record<string, string> = {}) => {
        const started = await start(who);
        expect(started.status).toBe(200);
        const saved = await confirm(who, started.body.data.id, { token, ...extra });
        expect({ status: saved.status, message: saved.body.message }).toEqual(expect.objectContaining({ status: 200 }));
        return saved.body.data;
    };

    it('nothing is saved until the provider confirms it; the first card is the principal; the same key answers the same method', async () => {
        const empty = await list('adds');
        expect(empty.status).toBe(200);
        expect(empty.body.data).toEqual(expect.objectContaining({ methods: [], renews_automatically: false, renewal_provider: null }));
        expect(empty.body.data.providers).toEqual(expect.arrayContaining(['fake', 'stripe']));

        const key = world.newKey();
        const started = await start('adds', { provider: 'fake' }, key);
        expect(started.status).toBe(200);
        const { id, next_action: next } = started.body.data;
        expect(next).toEqual(expect.objectContaining({ type: 'redirect', provider: 'fake' }));
        expect(next.url).toContain(`/billing/payment-methods?added=${id}`);
        expect(new URL(next.url).searchParams.get('token')).toBe(FAKE_TOKENS.SUCCESS);
        expect((await start('adds', { provider: 'fake' }, key)).body.data.id).toBe(id);
        expect((await list('adds')).body.data.methods).toEqual([]);

        // The person has not finished at the provider: 409 pending; a token that is not a card: the method is gone
        const waiting = await confirm('adds', id, {});
        expect({ status: waiting.status, reason: waiting.body.data?.reason }).toEqual({ status: 409, reason: 'pending' });
        const saved = await confirm('adds', id, { token: FAKE_TOKENS.SUCCESS, last4: '1111', brand: 'mastercard' });
        expect(saved.status).toBe(200);
        expect(saved.body.data).toEqual(expect.objectContaining({ id, provider: 'fake', type: 'card', brand: 'mastercard', last4: '1111', role: 'principal', expired: false }));
        // Called again it answers the same method
        expect((await confirm('adds', id, { token: FAKE_TOKENS.SUCCESS })).body.data).toEqual(saved.body.data);

        const failed = await start('adds');
        const refused = await confirm('adds', failed.body.data.id, { token: 'not_a_card' });
        expect({ status: refused.status, reason: refused.body.data?.reason }).toEqual({ status: 409, reason: 'setup_failed' });
        expect((await list('adds')).body.data.methods.map((method: any) => method.id)).toEqual([id]);
        // The audit is written in the background
        const audited = async () => Number((await world.sql("SELECT COUNT(*) AS n FROM audit_logs WHERE entity = 'PaymentMethod' AND entity_id = ?", [String(id)]))[0].n);
        for (let tries = 0; tries < 20 && await audited() === 0; tries++) await new Promise(resolve => setTimeout(resolve, 100));
        expect(await audited()).toBeGreaterThanOrEqual(1);
    });

    it('one backup, never the principal; any card can be the principal; a card that pays nothing can be removed', async () => {
        const [principal] = (await list('adds')).body.data.methods;
        const second = await add('adds', FAKE_TOKENS.DECLINE, { wallet: 'google_pay' });
        expect(second).toEqual(expect.objectContaining({ role: null, type: 'wallet', wallet: 'google_pay', last4: '0341' }));

        const onPrincipal = await role('adds', principal.id, 'backup');
        expect({ status: onPrincipal.status, reason: onPrincipal.body.data?.reason }).toEqual({ status: 409, reason: 'is_principal' });
        const backup = await role('adds', second.id, 'backup');
        expect(backup.status).toBe(200);
        expect(backup.body.data.methods.map((method: any) => [method.id, method.role])).toEqual([[principal.id, 'principal'], [second.id, 'backup']]);

        // The backup becomes the principal: the old principal is a plain card, there is no backup
        const swapped = await role('adds', second.id, 'principal');
        expect(swapped.body.data.methods.map((method: any) => [method.id, method.role])).toEqual([[second.id, 'principal'], [principal.id, null]]);
        // No plan renews with them: both can go
        expect((await remove('adds', principal.id)).status).toBe(200);
        const gone = await remove('adds', second.id);
        expect(gone.status).toBe(200);
        expect(gone.body.data.methods).toEqual([]);
        expect((await remove('adds', second.id)).status).toBe(404);
    });

    it('the fake one returns another test card each time; the same card again is the method already saved; a card kept with its ref only is read once', async () => {
        const started = await start('adds');
        const back = new URL(started.body.data.next_action.url).searchParams;
        const query = Object.fromEntries(['token', 'brand', 'last-digits', 'wallet'].filter(key => back.has(key)).map(key => [key, back.get(key) as string]));
        const first = await confirm('adds', started.body.data.id, query);
        expect(first.body.data).toEqual(expect.objectContaining({ id: started.body.data.id, brand: query.brand, last4: query['last-digits'], role: 'principal' }));

        // The same card at the provider: the new row closes and the answer is the saved method (the screen says it was already there)
        const again = await start('adds');
        const same = await confirm('adds', again.body.data.id, query);
        expect(same.status).toBe(200);
        expect(same.body.data.id).toBe(first.body.data.id);
        expect((await list('adds')).body.data.methods.map((method: any) => method.id)).toEqual([first.body.data.id]);

        // A card kept with its ref only (a checkout before 2.1x), never one of FAKE_SETUP_CARDS: the first one may be any of them. The list asks the provider once and keeps its card
        await world.sql(`INSERT INTO payment_methods (owner_id, organization_id, user_id, provider, provider_ref, status, type, role)
                         VALUES (?, ?, ?, 'fake', 'fake_tok_success.amex.0009', 'active', 'card', 'backup')`, [world.orgs.adds, world.orgs.adds, world.ids.adds]);
        const listed = (await list('adds')).body.data.methods;
        expect(listed.map((method: any) => [method.brand, method.last4, method.role])).toEqual([[query.brand, query['last-digits'], 'principal'], ['amex', '0009', 'backup']]);
        const kept = await world.sql("SELECT brand, last4, exp_year FROM payment_methods WHERE owner_id = ? AND provider_ref = 'fake_tok_success.amex.0009'", [world.orgs.adds]);
        expect(kept).toEqual([expect.objectContaining({ brand: 'amex', last4: '0009' })]);
        for (const method of listed.reverse()) expect((await remove('adds', method.id)).status).toBe(200);
    });

    it('the card of a checkout is the principal; the principal of a plan that renews by itself cannot go; the backup pays a declined renewal once', async () => {
        await world.buy('renews', { plan_code: world.plans.big, price_id: world.prices.big });
        const first = (await list('renews')).body.data;
        expect(first).toEqual(expect.objectContaining({ renews_automatically: true, renewal_provider: 'fake' }));
        expect(first.methods).toEqual([expect.objectContaining({ provider: 'fake', role: 'principal' })]);
        const [checkout] = first.methods;
        const last = await remove('renews', checkout.id);
        expect({ status: last.status, reason: last.body.data?.reason }).toEqual({ status: 409, reason: 'last_method_in_use' });

        // A card that is declined becomes the principal (the subscription charges it now), the card of the checkout the backup
        const declined = await add('renews', FAKE_TOKENS.DECLINE);
        expect((await role('renews', declined.id, 'principal')).status).toBe(200);
        expect((await role('renews', checkout.id, 'backup')).status).toBe(200);
        expect((await world.subscriptionOf('renews')).payment_method_ref).toBe(FAKE_TOKENS.DECLINE);
        const inUse = await remove('renews', declined.id);
        expect({ status: inUse.status, reason: inUse.body.data?.reason }).toEqual({ status: 409, reason: 'principal_in_use' });
        const shown = (await world.api().get('/me/subscription').set(world.as('renews'))).body.data.subscription.payment_method;
        expect(shown).toEqual({ type: 'card', brand: 'visa', last4: '0341', wallet: null, expired: false });

        // The period ended: the principal is declined and the backup pays it
        await world.age('renews', 31 * DAY, -60_000);
        const { id } = await world.subscriptionOf('renews');
        await paymentServices().maintenance.chargeRenewal(id);
        await paymentServices().maintenance.chargeRenewal(id);
        const renewals = (await world.paymentsOf('renews')).filter(row => row.purpose === 'renewal');
        expect(renewals).toEqual([expect.objectContaining({ status: 'succeeded', amount: '9000' })]);
        expect(JSON.parse(renewals[0].metadata)).toEqual(expect.objectContaining({ paid_with_backup: true }));
        expect(await world.subscriptionOf('renews')).toEqual(expect.objectContaining({ status: 'active' }));
        expect(charged.filter(event => event.ownerId === world.orgs.renews)).toEqual([expect.objectContaining({
            subscriptionId: id, paymentId: renewals[0].id, principal: { brand: 'visa', last4: '0341' }, backup: { brand: 'visa', last4: '4242' } })]);
    });

    it('the notice says that the principal was declined and the backup paid, in every language', () => {
        const notice = backupChargedNotice({ code: 'big', name: 'Big' } as any, { last4: '0341' }, { last4: '4242' }, 7, 'https://app.example.com/billing');
        expect(notice.code).toBe('PAYMENT_METHOD_BACKUP_CHARGED');
        expect(notice.texts.en.message).toContain('0341');
        expect(notice.texts.en.message).toContain('4242');
        expect(notice.texts.es.subject).toBe('Tu tarjeta de respaldo pagó tu plan');
        expect(Object.keys(notice.texts).sort()).toEqual(['en', 'es', 'ja', 'pt-BR', 'zh-CN']);
    });

    it('Stripe could not charge an invoice: Tenshi pays it with the backup, once', async () => {
        const subscriptionId = `sub_${run}_stripe`;
        await world.renewedByStripe('stripe', { plan_code: world.plans.big, price_id: world.prices.big }, subscriptionId);
        // The card of the first purchase (fake) is not of Stripe: a backup of Stripe, as the Payment Element saves it
        await world.sql(`INSERT INTO payment_methods (owner_id, organization_id, user_id, provider, provider_ref, provider_customer_ref, status, type, brand, last4,
                         exp_month, exp_year, role) VALUES (?, ?, ?, 'stripe', ?, ?, 'active', 'wallet', 'visa', '4242', 12, 2035, 'backup')`,
            [world.orgs.stripe, world.orgs.stripe, world.ids.stripe, `pm_${run}`, `cus_${run}`]);
        const invoice = `in_${run}_failed`;
        world.stripe.objects.set(invoice, { id: invoice, status: 'paid' });
        const event = { id: invoice, subscription: subscriptionId, billing_reason: 'subscription_cycle', currency: 'usd', amount_due: 9000, attempt_count: 1, status: 'open' };
        expect((await world.stripeSays('invoice.payment_failed', event)).status).toBe('ignored');
        expect((await world.stripeSays('invoice.payment_failed', event)).status).not.toBe('failed');
        expect(world.stripe.count('POST', `/v1/invoices/${invoice}/pay`)).toBe(1);
        expect(world.stripe.calls.find(call => call.path.endsWith('/pay'))?.form).toEqual({ payment_method: `pm_${run}`, off_session: 'true' });
        expect(charged.filter(event => event.ownerId === world.orgs.stripe)).toEqual([expect.objectContaining({ invoiceId: invoice, paymentId: null })]);
    });

    it('the card of a Stripe subscription is a saved method: the principal when there is none, the card of a renewal once', async () => {
        const subscriptionId = `sub_${run}_subscriber`;
        const card = (id: string, brand: string, last4: string, wallet: string | null = null) =>
            ({ id, object: 'payment_method', customer: `cus_${run}`, card: { brand, last4, exp_month: 4, exp_year: 2031, wallet: wallet ? { type: wallet } : null } });
        const opened = await world.post('/me/subscription', 'subscriber', { provider: 'stripe', flow: 'redirect', plan_code: world.plans.big, price_id: world.prices.bigStripe });
        expect(opened.status).toBe(200);
        const [payment] = (await world.paymentsOf('subscriber')).slice(-1);
        // What Stripe holds once the Checkout is paid: the subscription it opened charges the card the customer used (default_payment_method)
        world.stripe.objects.set(subscriptionId, { id: subscriptionId, status: 'active' });
        Object.assign(world.stripe.objects.get(payment.provider_payment_id), {
            mode: 'subscription', status: 'complete', payment_status: 'paid', amount_total: 9000, customer: `cus_${run}`,
            subscription: { id: subscriptionId, status: 'active', default_payment_method: card(`pm_${run}_first`, 'visa', '4242') },
        });
        const completed = { id: payment.provider_payment_id, client_reference_id: payment.reference, payment_status: 'paid', amount_total: 9000, currency: 'usd', subscription: subscriptionId };
        expect((await world.stripeSays('checkout.session.completed', completed)).status).toBe('processed');
        const listed = (await list('subscriber')).body.data;
        expect(listed.methods).toEqual([expect.objectContaining({ provider: 'stripe', type: 'card', brand: 'visa', last4: '4242', exp_month: 4, exp_year: 2031, role: 'principal' })]);
        expect(listed).toEqual(expect.objectContaining({ renews_automatically: true, renewal_provider: 'stripe' }));
        const shown = (await world.api().get('/me/subscription').set(world.as('subscriber'))).body.data.subscription.payment_method;
        expect(shown).toEqual({ type: 'card', brand: 'visa', last4: '4242', wallet: null, expired: false });

        // A renewal charged to another card (Apple Pay): one more saved method, not the principal; told twice, saved once
        const [start, end] = [new Date(), new Date(Date.now() + 30 * DAY)];
        world.stripe.objects.set(`pi_${run}_renew`, { id: `pi_${run}_renew`, customer: `cus_${run}`, payment_method: card(`pm_${run}_phone`, 'mastercard', '4444', 'apple_pay') });
        const invoice = { id: `in_${run}_renew`, subscription: subscriptionId, billing_reason: 'subscription_cycle', currency: 'usd', amount_paid: 9000, amount_due: 9000,
            status: 'paid', payment_intent: `pi_${run}_renew`, lines: { data: [{ period: { start: Math.floor(start.getTime() / 1000), end: Math.floor(end.getTime() / 1000) } }] } };
        expect((await world.stripeSays('invoice.paid', invoice)).status).toBe('processed');
        await world.stripeSays('invoice.paid', invoice);
        const after = (await list('subscriber')).body.data.methods;
        expect(after.map((method: any) => [method.last4, method.role, method.wallet])).toEqual([['4242', 'principal', null], ['4444', null, 'apple_pay']]);
        expect(Number((await world.sql("SELECT COUNT(*) AS n FROM payment_methods WHERE provider = 'stripe' AND provider_ref LIKE ?", [`pm_${run}_%`]))[0].n)).toBe(2);
    });

    it('a purchase of credits carries its payment in the history; the receipt only for who may read the receipts', async () => {
        const pack = await world.api().post('/credit_pack/add').set(world.as('root')).send({ name: `Pack ${run}`, credits: 500, price: 150, currency: 'USD' });
        expect(pack.status).toBe(200);
        const bought = await world.post(`/me/credits/packs/${pack.body.data.id}/purchase`, 'credits', CARD);
        expect(bought.status).toBe(200);
        const history = await world.api().get('/me/credits/history').set(world.as('credits'));
        expect(history.status).toBe(200);
        const purchase = history.body.data.rows.find((row: any) => row.type === 'purchase');
        const [receipt] = await world.receiptsOf('credits');
        const { method, ...paid } = purchase.payment;
        expect(paid).toEqual({ id: bought.body.data.payment.id, reference: bought.body.data.payment.reference, amount: 150, amount_display: '1.50', currency: 'USD',
                               status: 'succeeded', receipt_id: Number(receipt.id) });
        expect(method === null || (['card', 'wallet'].includes(method.type) && 'brand' in method && 'last4' in method)).toBe(true);
        expect(history.body.data.rows.filter((row: any) => row.type !== 'purchase').every((row: any) => row.payment === null)).toBe(true);

        // A member of the company without organization.billing sees the payment, not its receipt
        expect((await world.api().post('/organization_member/add').set(world.as('credits')).send({ user_id: world.ids.member })).status).toBe(200);
        const entered = await world.api().post('/me/organization').set(world.as('member')).send({ organization_id: world.orgs.credits });
        const member = { ...world.as('member'), authorization: `Bearer ${entered.body.data.access_token}` };
        const seen = await world.api().get('/me/credits/history').set(member);
        expect(seen.status).toBe(200);
        expect(seen.body.data.rows.find((row: any) => row.type === 'purchase').payment).toEqual(expect.objectContaining({ amount: 150, receipt_id: null }));
    });
});
