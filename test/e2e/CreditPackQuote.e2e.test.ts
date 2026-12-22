import { In } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { describeWithDb, newRunId } from '../support/testEnv';
import { CARD, MoneyWorld, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end: GET /me/credits/packs/:id/quote says what buying a pack of credits costs now, with the coupon its owner already redeemed, and the
    purchase charges exactly that. It writes nothing: the use of the coupon is counted when the payment succeeds. It only removes the rows it created.
*/

useMoneyWorldMode();
ConfigManager.getInstance().getConfig().MODULES.credits = true;
const run = newRunId();

describeWithDb('e2e: the total of a pack of credits before paying', () => {
    let world: MoneyWorld;
    let dollars: number;
    let yen: number;
    const PEOPLE = ['none', 'half', 'plans', 'prices', 'all', 'yen', 'amount', 'credit', 'member'];
    const code = (name: string) => `${name}${run}`.toUpperCase().slice(0, 40);
    const coupon = async (name: string, body: Record<string, unknown>) => {
        const added = await world.api().post('/coupon/add').set(world.as('root')).send({ code: code(name), name, duration: 'once', ...body });
        expect({ name, status: added.status }).toEqual({ name, status: 200 });
        world.couponIds.push(added.body.data.id);
    };
    const pack = async (name: string, price: number, currency: string): Promise<number> => {
        const added = await world.api().post('/credit_pack/add').set(world.as('root')).send({ name: `${name} ${run}`, credits: 1000, price, currency });
        expect({ name, status: added.status }).toEqual({ name, status: 200 });
        return added.body.data.id;
    };
    const redeem = async (who: string, name: string) => expect((await world.post('/me/coupons/redeem', who, { code: code(name) })).status).toBe(200);
    const quote = (who: string, id: number | string) => world.api().get(`/me/credits/packs/${id}/quote`).set(world.as(who));
    const written = async () => (await world.sql("SELECT (SELECT COUNT(*) FROM payments WHERE organization_id IN (?)) AS payments, (SELECT COALESCE(SUM(uses_left), 0) FROM coupon_redemptions WHERE tenant_id IN (?)) AS uses",
        [Object.values(world.orgs), Object.values(world.orgs)]))[0];

    beforeAll(async () => {
        world = await createMoneyWorld(run, PEOPLE);
        dollars = await pack('Dollars', 1999, 'USD');
        yen = await world.inCurrency('JPY', () => pack('Yen', 999, 'JPY'));
        await coupon('H50', { discount_type: 'percent', percent_off: 50 });
        await coupon('HPLANS', { discount_type: 'percent', percent_off: 50, applies_to_plans: [world.plans.team] });
        await coupon('HPRICES', { discount_type: 'percent', percent_off: 50, applies_to_prices: [world.prices.big] });
        await coupon('HALL', { discount_type: 'percent', percent_off: 100 });
        await coupon('HYEN', { discount_type: 'percent', percent_off: 33 });
        await coupon('HFIVE', { discount_type: 'amount', amount_off: 500, currency: 'USD' });
    });
    afterAll(async () => {
        const ds = await Database.getInstance();
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In(Object.values(world.orgs)) } })).map(wallet => wallet.id);
        if (wallets.length > 0) {
            for (const entity of [CreditLedgerEntry, CreditReservation, CreditLot]) await ds.getRepository(entity).delete({ wallet_id: In(wallets) } as any);
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await world.sql('DELETE FROM credit_packs WHERE name LIKE ?', [`% ${run}`]);
        await world.close();
    });

    /** [who] is told [expected] for [id], and the purchase charges that total. */
    const same = async (who: string, id: number, expected: Record<string, unknown>) => {
        const before = await written();
        const said = await quote(who, id);
        expect({ who, status: said.status, data: said.body.data }).toEqual({ who, status: 200, data: expect.objectContaining({ pack_id: id, credits: 1000, ...expected }) });
        expect(await written()).toEqual(before);
        const bought = await world.post(`/me/credits/packs/${id}/purchase`, who, CARD);
        expect(bought.status).toBe(200);
        const { total, discount, currency } = said.body.data;
        expect(bought.body.data.payment).toEqual(expect.objectContaining({ amount: total, currency, status: 'succeeded' }));
        expect(Number((await world.paymentsOf(who)).slice(-1)[0].discount_amount)).toBe(discount);
        return said.body.data;
    };

    it('a pack is in the one currency of the project: left out it is that one, another one is refused and the answer says which one', async () => {
        const added = await world.api().post('/credit_pack/add').set(world.as('root')).send({ name: `Plain ${run}`, credits: 500, price: 900 });
        expect([added.status, added.body.data.currency]).toEqual([200, 'USD']);
        const euros = await world.api().post('/credit_pack/add').set(world.as('root')).send({ name: `Euros ${run}`, credits: 500, price: 900, currency: 'EUR' });
        expect(euros.status).toBe(400);
        expect(euros.body.data.errors).toEqual([{ field: 'currency', code: 'invalid', params: { currency: 'USD' } }]);
        expect(euros.body.info).toContain('one currency');
    });

    it('without a coupon: its price', async () => {
        const said = await same('none', dollars, { currency: 'USD', price: 1999, discount: 0, coupon_code: null, total: 1999 });
        expect(said).toEqual(expect.objectContaining({ price_display: '19.99', discount_display: '0.00', total_display: '19.99' }));
    });

    it('with a coupon of 50 % that was already redeemed, and once: the next pack has its price again', async () => {
        await redeem('half', 'H50');
        // Redeemed and not used yet: the route of the coupon says the same total as the quote of the pack (it is that same redemption)
        const ofCoupon = () => world.api().get('/me/coupons/quote').query({ code: code('H50'), pack_id: dollars }).set(world.as('half'));
        expect((await ofCoupon()).body.data).toEqual(expect.objectContaining({ code: code('H50'), price: 1999, discount_amount: 999, total: 1000 }));
        await same('half', dollars, { price: 1999, discount: 999, coupon_code: code('H50'), total: 1000 });
        // Used by that purchase: its only use for this owner is taken
        expect((await ofCoupon()).body.data).toEqual({ reason: 'limit_reached' });
        await same('half', dollars, { discount: 0, coupon_code: null, total: 1999 });
    });

    it('a coupon limited to plans or to prices, or one that would leave nothing to pay: no discount, as in the purchase', async () => {
        for (const [who, name] of [['plans', 'HPLANS'], ['prices', 'HPRICES'], ['all', 'HALL']] as const) {
            await redeem(who, name);
            await same(who, dollars, { discount: 0, coupon_code: null, total: 1999 });
        }
    });

    it('in yen (no decimals), and a fixed amount only in its currency', async () => {
        await redeem('yen', 'HYEN');
        const said = await same('yen', yen, { currency: 'JPY', price: 999, discount: 329, coupon_code: code('HYEN'), total: 670 });
        expect(said.total_display).toBe('670');
        await redeem('amount', 'HFIVE');
        await same('amount', yen, { discount: 0, coupon_code: null, total: 999 });
        await same('amount', dollars, { discount: 500, coupon_code: code('HFIVE'), total: 1499 });
    });

    it('the credit of the owner is for its plan: neither the quote nor the purchase use it', async () => {
        await world.buy('credit', { plan_code: world.plans.team, price_id: world.prices.month, quantity: 1 });
        await world.sql('UPDATE subscriptions SET credit_balance = 5000 WHERE current_owner = ?', [world.orgs.credit]);
        const said = await same('credit', dollars, { total: 1999 });
        expect(Object.keys(said)).not.toContain('credit');
        expect(await world.creditOf('credit')).toBe(5000);
    });

    it('the same errors as the purchase', async () => {
        const off = await pack('Off', 500, 'USD');
        await world.sql('UPDATE credit_packs SET is_active = 0 WHERE id = ?', [off]);
        for (const id of [off, 999999999, 'x']) {
            const [said, bought] = [await quote('none', id), await world.post(`/me/credits/packs/${id}/purchase`, 'none', CARD)];
            expect({ id, status: said.status, data: said.body.data }).toEqual({ id, status: bought.status, data: bought.body.data });
            expect(said.status).toBe(404);
        }
        // A member that does not pay for the company
        expect((await world.api().post('/organization_member/add').set(world.as('none')).send({ user_id: world.ids.member })).status).toBe(200);
        const entered = await world.api().post('/me/organization').set(world.as('member')).send({ organization_id: world.orgs.none });
        const member = { ...world.as('member'), authorization: `Bearer ${entered.body.data.access_token}` };
        expect((await world.api().get(`/me/credits/packs/${dollars}/quote`).set(member)).status).toBe(403);
        expect((await world.api().post(`/me/credits/packs/${dollars}/purchase`).set(member).set('Idempotency-Key', world.newKey()).send(CARD)).status).toBe(403);
    });

    it('GET /me/coupons says what each redeemed coupon is for', async () => {
        const limits = async (who: string) => (await world.api().get('/me/coupons').set(world.as(who))).body.data.map((row: any) => row.limited_to_plans);
        expect(await limits('half')).toEqual([null]);
        expect(await limits('plans')).toEqual([[world.plans.team]]);
        // Limited to some prices: the plans of those prices
        expect(await limits('prices')).toEqual([[world.plans.big]]);
    });
});
