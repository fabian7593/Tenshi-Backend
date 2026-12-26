import ConfigManager from '@TenshiJS/config/ConfigManager';
import { autoPayService } from '@TenshiJS/credits/AutoPay';
import { organizationOwner } from '@TenshiJS/credits/CreditOwner';
import { paymentServices } from '@TenshiJS/payments';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { PaymentProviderFactory } from '@TenshiJS/payments/PaymentProviderFactory';
import { describeWithDb, newRunId } from '../support/testEnv';
import { DAY, MoneyWorld, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end, in multi-tenant mode: a company changes hands and the card of who leaves never pays it again (tenshi/payments/PayerChange.ts).
      - the cards of the old owner are taken out (the one being saved too), the provider forgets them, the plan goes on until the day it is
        paid and the next period charges nobody; both people are told, and the card of the new owner pays from then on;
      - a card the new owner had already saved becomes the principal; the card of another person stays and goes on paying;
      - a provider that renews by itself (Stripe) is told to end it, now or as soon as it answers;
      - the automatic purchase of AI credits is turned off; a trial that was going to charge the card does not;
      - a hand-over that is refused changes nothing.
    It only removes the rows it created.
*/

useMoneyWorldMode();
const config = ConfigManager.getInstance().getConfig();
config.MODULES.credits = true;
const run = newRunId();
const NOW = 'ORGANIZATION_OWNER_NOW';
const BEFORE = 'ORGANIZATION_OWNER_BEFORE';

describeWithDb('e2e: a company changes hands and the card of who leaves stops paying it', () => {
    let world: MoneyWorld;
    let packId = 0;
    const PEOPLE = ['ana', 'anaNext', 'bea', 'beaNext', 'cat', 'catNext', 'catAdmin', 'dan', 'danNext', 'eva', 'evaNext', 'fay', 'fayNext'];

    beforeAll(async () => {
        world = await createMoneyWorld(run, PEOPLE);
        packId = (await world.api().post('/credit_pack/add').set(world.as('root')).send({ name: `Auto ${run}`, credits: 500, price: 150, currency: 'USD' })).body.data.id;
    });

    afterAll(async () => {
        const orgs = Object.values(world.orgs);
        const wallets = 'SELECT id FROM credit_wallets WHERE owner_id IN (?)';
        for (const table of ['credit_auto_pay', 'credit_ledger', 'credit_lots', 'credit_reservations']) await world.sql(`DELETE FROM ${table} WHERE wallet_id IN (${wallets})`, [orgs]);
        await world.sql('DELETE FROM credit_wallets WHERE owner_id IN (?)', [orgs]);
        await world.sql('DELETE FROM credit_packs WHERE name LIKE ?', [`% ${run}`]);
        await world.sql('DELETE FROM provider_subscription_endings WHERE provider_subscription_id LIKE ?', [`sub_${run}%`]);
        await world.close();
    });

    /** [who] is a member of the company of [owner] with [role] and works in it from now on (their own company is kept for the cleaning). */
    const join = async (who: string, owner: string, role: string = config.ROLES.ADMIN_ROLE): Promise<number> => {
        const added = await world.api().post('/organization_member/add').set(world.as(owner)).send({ user_id: world.ids[who], role_code: role });
        expect({ status: added.status, message: added.body.message }).toEqual(expect.objectContaining({ status: 200 }));
        world.orgs[`own ${who}`] = world.orgs[who];
        world.orgs[who] = world.orgs[owner];
        await world.enter(who);
        return Number(added.body.data.id);
    };
    const save = async (who: string, token: string = FAKE_TOKENS.SUCCESS, card: Record<string, string> = {}) => {
        const started = await world.post('/me/payment_methods', who, { provider: 'fake' });
        const saved = await world.api().post(`/me/payment_methods/${started.body.data.id}/confirm`).set(world.as(who)).send({ return: { token, ...card } });
        expect({ status: saved.status, message: saved.body.message }).toEqual(expect.objectContaining({ status: 200 }));
        return saved.body.data;
    };
    const setRole = (who: string, id: number, role: string) => world.api().patch(`/me/payment_methods/${id}`).set(world.as(who)).send({ role });
    const handOver = async (owner: string, memberId: number) => {
        const answer = await world.api().post(`/organization_member/${memberId}/transfer_ownership`).set(world.as(owner)).send({});
        expect({ status: answer.status, message: answer.body.message }).toEqual(expect.objectContaining({ status: 200 }));
    };
    const cardsOf = async (who: string) => (await world.api().get('/me/payment_methods').set(world.as(who))).body.data;
    const rowsOf = (who: string) => world.sql('SELECT user_id, status, role, removed_at FROM payment_methods WHERE owner_id = ? ORDER BY id', [world.orgs[who]]);
    const renewalsOf = async (who: string) => (await world.paymentsOf(who)).filter(row => row.purpose === 'renewal');
    /** What [who] was told with the notice [code] (written in the background). */
    const told = async (who: string, code: string): Promise<string> => {
        for (let tries = 0; ; tries++) {
            const [row] = await world.sql('SELECT email_message AS message FROM user_notifications WHERE user_receive = ? AND notification = ?', [world.ids[who], code]);
            if (row || tries >= 50) return String(row?.message ?? '');
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    };

    it('the cards of the old owner are out, the plan goes on until the day it is paid and nobody is charged; the card of the new owner pays it later', async () => {
        const forgotten: string[] = [];
        const fake: any = PaymentProviderFactory.forName('fake');
        fake.removePaymentMethod = async (ref: string) => { forgotten.push(ref); };
        try {
            await world.buy('ana', { plan_code: world.plans.big, price_id: world.prices.big });
            const backup = await save('ana', FAKE_TOKENS.DECLINE);
            expect((await setRole('ana', backup.id, 'backup')).status).toBe(200);
            // One more that the provider has not confirmed
            const pending = await world.post('/me/payment_methods', 'ana', { provider: 'fake' });
            const memberId = await join('anaNext', 'ana');
            const before = await world.subscriptionOf('ana');
            expect(before.payment_method_ref).toBe(FAKE_TOKENS.SUCCESS);

            await handOver('ana', memberId);
            const rows = await rowsOf('ana');
            expect(rows).toHaveLength(3);
            for (const row of rows) expect(row).toEqual(expect.objectContaining({ user_id: world.ids.ana, role: null, removed_at: expect.anything() }));
            expect(forgotten.sort()).toEqual([FAKE_TOKENS.DECLINE, FAKE_TOKENS.SUCCESS].sort());
            const after = await world.subscriptionOf('ana');
            expect(after).toEqual(expect.objectContaining({ id: before.id, status: 'active', plan_code: world.plans.big, payment_method_ref: null, user_id: world.ids.anaNext }));
            expect(new Date(after.current_period_end)).toEqual(new Date(before.current_period_end));

            // The new owner sees no card of anybody else, and a plan that nobody pays by itself
            await world.enter('anaNext');
            expect(await cardsOf('anaNext')).toEqual(expect.objectContaining({ methods: [], renews_automatically: false, renewal_provider: null }));
            // The card that was being saved does not come in later
            await world.enter('ana');
            const late = await world.api().post(`/me/payment_methods/${pending.body.data.id}/confirm`).set(world.as('ana')).send({ return: { token: FAKE_TOKENS.SUCCESS } });
            expect(late.status).toBe(404);

            const year = String(new Date(before.current_period_end).getUTCFullYear());
            const now = await told('anaNext', NOW);
            expect(now).toContain('The card Ana Money ana had saved here was taken out and will not be charged. The plan runs until ');
            expect(now).toContain(year);
            expect(now).toContain('add your card so it renews, or pay before that day.');
            expect(now).not.toContain('AI credits');
            expect(await told('ana', BEFORE)).toContain('The card you had saved there was taken out and will not be charged again. If it was not you, change your password');
            const [audit] = await world.sql("SELECT changes FROM audit_logs WHERE action = 'organization.ownership_transferred' AND entity_id = ?", [world.orgs.ana]);
            expect(JSON.parse(String(audit.changes))).toEqual(expect.objectContaining({ to_user_id: world.ids.anaNext, cards_removed: 2 }));
            const removals = await world.sql("SELECT changes FROM audit_logs WHERE action = 'payment_method.removed' AND created_date >= ? AND changes LIKE ?", [world.startedAt, `%${world.orgs.ana}%`]);
            expect(removals.map((row: any) => JSON.parse(String(row.changes)).reason)).toEqual(['owner_changed', 'owner_changed']);

            // The period ends: no card is charged, the plan waits for the payment
            await world.age('ana', 31 * DAY, -60_000);
            await world.maintenance();
            await paymentServices().maintenance.chargeRenewal(before.id);
            expect(await renewalsOf('ana')).toEqual([]);
            expect((await world.subscriptionOf('ana')).status).toBe('past_due');

            // The new owner saves theirs: it is the principal and it pays, in their name
            expect(await save('anaNext')).toEqual(expect.objectContaining({ role: 'principal' }));
            expect((await world.subscriptionOf('ana')).payment_method_ref).toBe(FAKE_TOKENS.SUCCESS);
            await paymentServices().maintenance.chargeRenewal(before.id);
            expect(await renewalsOf('ana')).toEqual([expect.objectContaining({ status: 'succeeded', user_id: world.ids.anaNext })]);
        } finally {
            delete fake.removePaymentMethod;
        }
    });

    it('a card the new owner had already saved is the principal from now on, and there is nothing to pay by hand', async () => {
        await world.buy('bea', { plan_code: world.plans.big, price_id: world.prices.big });
        const memberId = await join('beaNext', 'bea');
        const theirs = await save('beaNext', FAKE_TOKENS.DECLINE);
        expect(theirs.role).toBeNull();
        await handOver('bea', memberId);
        await world.enter('beaNext');
        const cards = await cardsOf('beaNext');
        expect(cards.methods.map((method: any) => [method.id, method.role])).toEqual([[theirs.id, 'principal']]);
        expect(cards.renews_automatically).toBe(true);
        expect((await world.subscriptionOf('bea')).payment_method_ref).toBe(FAKE_TOKENS.DECLINE);
        const now = await told('beaNext', NOW);
        expect(now).toContain('was taken out and will not be charged');
        expect(now).not.toContain('The plan runs until');
    });

    it('the card of another person stays, with its role, and goes on paying', async () => {
        await world.buy('cat', { plan_code: world.plans.big, price_id: world.prices.big });
        const memberId = await join('catNext', 'cat');
        await join('catAdmin', 'cat');
        const admin = await save('catAdmin', FAKE_TOKENS.DECLINE);
        expect((await setRole('catAdmin', admin.id, 'principal')).status).toBe(200);
        await handOver('cat', memberId);
        await world.enter('catNext');
        expect((await cardsOf('catNext')).methods.map((method: any) => [method.id, method.role])).toEqual([[admin.id, 'principal']]);
        expect(await world.subscriptionOf('cat')).toEqual(expect.objectContaining({ payment_method_ref: FAKE_TOKENS.DECLINE, user_id: world.ids.catNext }));
        expect(await told('catNext', NOW)).not.toContain('The plan runs until');
    });

    it('a plan that Stripe renews with the account of the old owner is ended there; when Stripe does not answer, the job insists', async () => {
        const [first, second] = [`sub_${run}_dan`, `sub_${run}_eva`];
        const customer = `cus_${run}`;
        for (const [owner, next, id] of [['dan', 'danNext', first], ['eva', 'evaNext', second]]) {
            await world.renewedByStripe(owner, { plan_code: world.plans.big, price_id: world.prices.big }, id);
            await world.sql("UPDATE payment_methods SET provider = 'stripe', provider_ref = ?, provider_customer_ref = ? WHERE owner_id = ?", [`pm_${run}_${owner}`, customer, world.orgs[owner]]);
            const memberId = await join(next, owner);
            if (owner === 'eva') world.stripe.refusals.set(`DELETE /v1/subscriptions/${second}`, 500);
            await handOver(owner, memberId);
            expect(await world.subscriptionOf(owner)).toEqual(expect.objectContaining({ status: 'active', provider_subscription_id: null, payment_method_ref: null, user_id: world.ids[next] }));
            // A card saved at Stripe does not renew it: they pay
            const now = await told(next, NOW);
            expect(now).toContain('pay before that day to keep it.');
            expect(now).not.toContain('add your card');
        }
        expect(world.stripe.count('DELETE', first)).toBe(1);
        expect(world.stripe.count('POST', `pm_${run}_dan/detach`)).toBe(1);
        // The next card of the company is not kept under the customer of who left
        expect(await paymentServices().methods.methods.customerRefOf(world.orgs.dan, 'stripe')).toBeNull();
        const waiting = async () => (await world.sql('SELECT ended_at FROM provider_subscription_endings WHERE provider_subscription_id = ?', [second]))[0].ended_at;
        expect(await waiting()).toBeNull();
        world.stripe.refusals.clear();
        await world.maintenance();
        expect(await waiting()).not.toBeNull();
    });

    it('the automatic purchase of AI credits is turned off, and a trial that was going to charge the card does not', async () => {
        await world.buy('fay', { plan_code: world.plans.big, price_id: world.prices.big });
        await world.sql("UPDATE subscriptions SET status = 'trialing' WHERE current_owner = ?", [world.orgs.fay]);
        const chosen = await world.api().put('/me/credits/auto-pay').set(world.as('fay')).send({ mode: 'top_up', pack_id: packId, threshold: 100, max_per_month: 2 });
        expect({ status: chosen.status, message: chosen.body.message }).toEqual(expect.objectContaining({ status: 200 }));
        const memberId = await join('fayNext', 'fay');

        // Refused (the new owner has too many companies): the card, the plan and the purchase stay as they were
        const most = config.TENANCY.MAX_OWNED_ORGANIZATIONS;
        config.TENANCY.MAX_OWNED_ORGANIZATIONS = 1;
        try {
            const refused = await world.api().post(`/organization_member/${memberId}/transfer_ownership`).set(world.as('fay')).send({});
            expect({ status: refused.status, reason: refused.body.data?.reason }).toEqual({ status: 409, reason: 'organization_limit' });
        } finally {
            config.TENANCY.MAX_OWNED_ORGANIZATIONS = most;
        }
        expect((await cardsOf('fay')).methods).toHaveLength(1);
        const setting = async () => (await autoPayService().read(organizationOwner(world.orgs.fay))).setting;
        expect(await setting()).toEqual(expect.objectContaining({ is_active: true, payer_id: world.ids.fay }));

        await handOver('fay', memberId);
        expect(await setting()).toEqual(expect.objectContaining({ is_active: false, payer_id: world.ids.fayNext }));
        const now = await told('fayNext', NOW);
        expect(now).toContain('The plan runs until ');
        expect(now).toContain('The automatic purchase of AI credits was turned off; turn it on again if you want it.');
        const { id } = await world.subscriptionOf('fay');
        await world.age('fay', 31 * DAY, -60_000);
        await world.maintenance();
        await paymentServices().maintenance.chargeRenewal(id);
        expect((await world.paymentsOf('fay')).filter(row => row.purpose !== 'subscription')).toEqual([]);
    });
});
