import { MoneyRules1795478404570 } from '@TenshiJS/migrations/billing/1795478404570-MoneyRules';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { describeWithDb, newRunId } from '../support/testEnv';
import { CARD, DAY, MoneyWorld, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end: a database that already had customers (ADR 0033). An older version did not write what was paid for each period, and left the
    credit of an owner on the subscription that ended. The migration writes both from what that database has (its payments, its charges of 0,
    its changes and its periods), so nobody loses the credit of a period it already paid.

    Each company buys with the code of now; the rows an older version would not have are removed; and the migration must write them again,
    the same ones. It only removes the rows it created.
*/

useMoneyWorldMode();
const run = newRunId();

describeWithDb('e2e: the migration of the money rules on a database with customers', () => {
    let world: MoneyWorld;
    const PEOPLE = ['plain', 'half', 'ahead', 'twoahead', 'down', 'prepaid', 'covered', 'gift', 'moved', 'gone', 'stripe', 'raised', 'refunded', 'twice', 'before', 'after'];
    const monthly = (quantity: number) => ({ plan_code: world.plans.team, price_id: world.prices.month, quantity });
    const big = () => ({ plan_code: world.plans.big, price_id: world.prices.big });

    beforeAll(async () => { world = await createMoneyWorld(run, PEOPLE); });
    afterAll(async () => { await world.close(); });

    const migrate = async () => {
        const runner = (await Database.getInstance()).createQueryRunner();
        try {
            await new MoneyRules1795478404570().up(runner);
        } finally {
            await runner.release();
        }
    };
    const rowsOf = async (who: string): Promise<any[]> => (await world.sql(
        'SELECT x.payment_id, x.amount, x.paid, x.period_start, x.period_end FROM period_payments x JOIN subscriptions s ON s.id = x.subscription_id WHERE s.current_owner = ? ORDER BY x.id', [world.orgs[who]]))
        .map((row: any) => ({ payment: row.payment_id, amount: Number(row.amount), paid: Number(row.paid), start: new Date(row.period_start).getTime(), end: new Date(row.period_end).getTime() }));
    const asOlderVersion = async () => world.sql('DELETE FROM period_payments WHERE subscription_id IN (SELECT id FROM subscriptions WHERE tenant_id IN (?))', [Object.values(world.orgs)]);
    const renew = async (who: string) => {
        const answer = await world.post('/me/subscription/renew', who, CARD);
        expect({ who, status: answer.status }).toEqual({ who, status: 200 });
        return answer.body.data;
    };
    const mine = async (who: string) => (await world.api().get('/me/subscription').set(world.as(who))).body.data;

    it('writes what each company paid: one period, a coupon, the next periods paid early, a prepaid plan, a charge the credit covered', async () => {
        const code = `OLD${run}`.toUpperCase().slice(0, 40);
        const coupon = await world.api().post('/coupon/add').set(world.as('root')).send({ code, name: 'Half', discount_type: 'percent', percent_off: 50, duration: 'once' });
        world.couponIds.push(coupon.body.data.id);
        const prepaid = (await world.api().post('/plan_price/add').set(world.as('root'))
            .send({ plan_id: world.planIds[1], type: 'prepaid', currency: 'USD', interval: 'month', period_count: 3, amount: 24000 })).body.data.id;

        await world.buy('plain', monthly(2));
        await world.buy('half', { ...monthly(4), coupon_code: code });
        await world.buy('ahead', monthly(2));
        await renew('ahead');
        await world.buy('twoahead', monthly(1));
        await renew('twoahead');
        await renew('twoahead');
        // The next period is paid at the price of the downgrade that waits for it
        await world.buy('down', big());
        expect((await world.post('/me/subscription/change', 'down', { ...CARD, price_id: world.prices.month, quantity: 1 })).body.data.change.status).toBe('scheduled');
        expect((await renew('down')).payment.amount).toBe(700);
        await world.buy('prepaid', { plan_code: world.plans.big, price_id: prepaid });
        await world.buy('prepaid', { plan_code: world.plans.big, price_id: prepaid });
        await world.buy('covered', monthly(1));
        await world.sql('UPDATE subscriptions SET credit_balance = 700 WHERE current_owner = ?', [world.orgs.covered]);
        expect((await renew('covered')).payment).toBeNull();
        await world.api().post('/subscriptions').set(world.as('root')).send({ user_id: world.ids.gift, organization_id: world.orgs.gift, plan_code: world.plans.big, forever: true });

        const people = ['plain', 'half', 'ahead', 'twoahead', 'down', 'prepaid', 'covered', 'gift'];
        const wanted = new Map<string, any[]>();
        for (const who of people) wanted.set(who, await rowsOf(who));
        expect(people.map(who => [who, wanted.get(who)!.map(row => [row.amount, row.paid])])).toEqual([
            ['plain', [[1400, 1400]]], ['half', [[2800, 1400]]], ['ahead', [[1400, 1400], [1400, 1400]]], ['twoahead', [[700, 700], [700, 700], [700, 700]]],
            ['down', [[9000, 9000], [700, 700]]], ['prepaid', [[24000, 24000], [24000, 24000]]], ['covered', [[700, 700], [700, 700]]], ['gift', []],
        ]);
        const quoteOf = async (who: string) =>
            (await world.api().get(`/me/subscription/change/quote?price_id=${world.prices.big}`).set(world.as(who))).body.data.credit;
        const credit = await quoteOf('ahead');
        expect(credit).toBeGreaterThanOrEqual(2799);

        await asOlderVersion();
        expect(await rowsOf('ahead')).toEqual([]);
        await migrate();
        // It can run again: what it wrote stays as it is
        await migrate();
        for (const who of people) {
            const written = await rowsOf(who);
            expect({ who, rows: written.map(({ payment, amount, paid }) => ({ payment, amount, paid })) })
                .toEqual({ who, rows: wanted.get(who)!.map(({ payment, amount, paid }) => ({ payment, amount, paid })) });
            // The months that were not recorded are counted back from the end: at most the days a short month lacks
            written.forEach((row, index) => {
                expect(Math.abs(row.start - wanted.get(who)![index].start)).toBeLessThanOrEqual(3 * DAY);
                expect(Math.abs(row.end - wanted.get(who)![index].end)).toBeLessThanOrEqual(3 * DAY);
            });
        }
        expect(Math.abs(await quoteOf('ahead') - credit)).toBeLessThanOrEqual(1);
    });

    it('the seats added in the middle of a period have their own payment: a raise that was refunded is not a credit again', async () => {
        const people = ['raised', 'refunded', 'twice', 'before', 'after'];
        const raise = async (who: string, quantity: number) => {
            const answer = await world.post('/me/subscription/seats', who, { ...CARD, quantity });
            expect({ who, status: answer.status, change: answer.body.data?.change?.status }).toEqual({ who, status: 200, change: 'applied' });
            return answer.body.data.payment;
        };
        const refund = async (payment: any) => expect((await world.refund(payment.id)).status).toBe(200);
        for (const who of people) {
            await world.buy(who, monthly(4));
            await world.age(who, 15 * DAY, 15 * DAY);
            await world.sql('UPDATE payments SET created_date = created_date - INTERVAL 15 DAY, succeeded_at = succeeded_at - INTERVAL 15 DAY WHERE organization_id = ?', [world.orgs[who]]);
        }
        await raise('raised', 10);
        const taken = await raise('refunded', 10);
        expect(Math.abs(taken.amount - 2100)).toBeLessThanOrEqual(1);
        await refund(taken);
        const [first] = [await raise('twice', 6), await raise('twice', 10)];
        await refund(first);
        // The raise and then the next period, and the next period and then the raise (which pays both)
        const early = await raise('before', 10);
        await renew('before');
        await refund(early);
        await renew('after');
        const both = await raise('after', 10);
        expect(Math.abs(both.amount - 6300)).toBeLessThanOrEqual(1);
        await world.refund(both.id, 5000);

        const credits = async () => {
            const said: Record<string, number> = {};
            for (const who of people) said[who] = (await world.api().get(`/me/subscription/change/quote?price_id=${world.prices.big}`).set(world.as(who))).body.data.credit;
            return said;
        };
        const wanted = await credits();
        for (const [who, amount] of Object.entries({ raised: 3500, refunded: 1400, twice: 2800, before: 8400, after: 5500 })) {
            expect({ who, near: Math.abs(wanted[who] - amount) <= 2 ? amount : wanted[who] }).toEqual({ who, near: amount });
        }
        await asOlderVersion();
        await migrate();
        await migrate();
        const written = await credits();
        for (const who of people) expect({ who, near: Math.abs(written[who] - wanted[who]) <= 2 ? wanted[who] : written[who] }).toEqual({ who, near: wanted[who] });
    });

    it('the balance left on a subscription that ended goes to the current one of the same currency, once; the others stay with the owner', async () => {
        const leaveOnEnded = async (who: string, price: number, plan: string, amount: number) => world.sql(
            "INSERT INTO subscriptions (user_id, tenant_id, current_owner, plan_code, price_id, credit_balance, status, current_period_start, current_period_end, canceled_at, ended_at) " +
            "VALUES (?, ?, NULL, ?, ?, ?, 'canceled', NOW(), NOW(), NOW(), NOW())", [world.ids[who], world.orgs[who], plan, price, amount]);
        await world.buy('moved', monthly(2));
        await leaveOnEnded('moved', world.prices.big, world.plans.big, 500);
        await leaveOnEnded('moved', world.prices.month, world.plans.team, 100);
        await leaveOnEnded('moved', world.prices.bigEuro, world.plans.big, 300);
        await leaveOnEnded('gone', world.prices.big, world.plans.big, 800);
        const atStripe = `sub_old_${run}`;
        await world.renewedByStripe('stripe', monthly(2), atStripe);
        await leaveOnEnded('stripe', world.prices.month, world.plans.team, 500);

        await migrate();
        await migrate();
        expect(Number((await world.subscriptionOf('moved')).credit_balance)).toBe(600);
        const moved = await mine('moved');
        expect(moved.owner_credit).toEqual([{ currency: 'EUR', amount: 300, amount_display: '3.00' }, { currency: 'USD', amount: 600, amount_display: '6.00' }]);
        // The next renewal uses it: 14.00 - 6.00
        expect(moved.subscription.next_charge).toEqual(expect.objectContaining({ amount: 1400, credit: 600, total: 800 }));

        // Stripe would charge the whole price and never use it: the maintenance ends its subscription there, and Tenshi renews
        expect(await world.subscriptionOf('stripe')).toEqual(expect.objectContaining({ credit_balance: '500', provider_subscription_id: atStripe }));
        await world.maintenance();
        expect((await world.subscriptionOf('stripe')).provider_subscription_id).toBeNull();
        expect(world.stripe.count('DELETE', atStripe)).toBe(1);
        expect((await mine('stripe')).subscription.next_charge).toEqual(expect.objectContaining({ amount: 1400, credit: 500, total: 900 }));

        // With no subscription it waits for the next purchase
        expect((await mine('gone')).owner_credit).toEqual([{ currency: 'USD', amount: 800, amount_display: '8.00' }]);
        expect((await world.buy('gone', big())).payment.amount).toBe(8200);
        expect(await world.creditOf('gone')).toBe(0);
    });
});
