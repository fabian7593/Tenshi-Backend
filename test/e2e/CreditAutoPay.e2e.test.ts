import ConfigManager from '@TenshiJS/config/ConfigManager';
import { autoPayService } from '@TenshiJS/credits/AutoPay';
import { creditService } from '@TenshiJS/credits/CreditService';
import { organizationOwner } from '@TenshiJS/credits/CreditOwner';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { describeWithDb, newRunId } from '../support/testEnv';
import { MoneyWorld, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end (3.1.3), in multi-tenant mode: how a company pays its AI by itself when its credits run out.
      - nothing without a principal card that can be charged by itself; the overage only when the platform and the plan offer it;
      - the top-up buys its pack when the credits are low, at most max_per_month times; a declined card pauses it and tells the
        payer; the retry pays and ends the pause;
      - the overage lends what a call misses up to the limit, charges a pack per tranche and the rest when the month ends,
        and a charge that fails pauses the AI until the retry pays it.
    It only removes the rows it created.
*/

useMoneyWorldMode();
const config = ConfigManager.getInstance().getConfig();
config.MODULES.credits = true;
const run = newRunId();

describeWithDb('e2e: the automatic payments of the AI credits (top-up and overage)', () => {
    let world: MoneyWorld;
    let packId = 0;
    let planCode = '';
    let priceId = 0;
    const PEOPLE = ['nocard', 'payer', 'over'];

    beforeAll(async () => {
        world = await createMoneyWorld(run, PEOPLE);
        const pack = await world.api().post('/credit_pack/add').set(world.as('root')).send({ name: `Auto ${run}`, credits: 500, price: 150, currency: 'USD' });
        expect(pack.status).toBe(200);
        packId = pack.body.data.id;
        // A plan whose customers may use up to 1000 credits and pay them later
        planCode = `over-${run}`;
        const plan = await world.api().post('/plan/add').set(world.as('root')).send({ code: planCode, name: 'Overage', credits: { ai: 100 }, credits_overage: { ai: 1000 } });
        expect({ status: plan.status, message: plan.body.message }).toEqual(expect.objectContaining({ status: 200 }));
        world.planIds.push(plan.body.data.id);
        expect(plan.body.data.credits).toEqual([{ type: 'ai', name: 'AI credits', credits: 100, rollover_max: 0, overage_max: 1000 }]);
        priceId = (await world.api().post('/plan_price/add').set(world.as('root')).send({ plan_id: plan.body.data.id, type: 'recurring', currency: 'USD', interval: 'month', amount: 900 })).body.data.id;
    });

    afterAll(async () => {
        config.CREDITS.OVERAGE.ENABLED = false;
        const orgs = Object.values(world.orgs);
        const wallets = `SELECT id FROM credit_wallets WHERE owner_id IN (?)`;
        await world.sql(`DELETE FROM credit_auto_pay WHERE wallet_id IN (${wallets})`, [orgs]);
        await world.sql(`DELETE FROM credit_ledger WHERE wallet_id IN (${wallets})`, [orgs]);
        await world.sql(`DELETE FROM credit_lots WHERE wallet_id IN (${wallets})`, [orgs]);
        await world.sql(`DELETE FROM credit_reservations WHERE wallet_id IN (${wallets})`, [orgs]);
        await world.sql('DELETE FROM credit_wallets WHERE owner_id IN (?)', [orgs]);
        await world.sql('DELETE FROM credit_packs WHERE name LIKE ?', [`% ${run}`]);
        await world.sql('DELETE FROM plan_credits WHERE plan_id IN (?)', [world.planIds]);
        await world.close();
    });

    const read = async (who: string) => (await world.api().get('/me/credits/auto-pay').set(world.as(who))).body.data;
    const choose = (who: string, body: Record<string, unknown>) => world.api().put('/me/credits/auto-pay').set(world.as(who)).send(body);
    const available = async (who: string) => (await world.api().get('/me/credits').set(world.as(who))).body.data.available as number;
    const autoPayments = async (who: string) => (await world.paymentsOf(who)).filter(row => JSON.parse(row.metadata ?? '{}').auto_pay_id);
    const setCard = (who: string, token: string) => world.sql("UPDATE payment_methods SET provider_ref = ? WHERE owner_id = ? AND role = 'principal'", [token, world.orgs[who]]);
    const reason = (answer: any) => ({ status: answer.status, reason: answer.body.data?.reason ?? null });

    it('without a principal card nothing can be chosen; the overage needs the platform and the plan', async () => {
        const empty = await read('nocard');
        expect(empty).toEqual({ setting: null, options: { top_up: { available: true, max_per_month: 10 }, overage: { available: false, plan_max: 0, max_loss_usd: 0 }, card: null } });
        const refused = await choose('nocard', { mode: 'top_up', pack_id: packId, threshold: 100, max_per_month: 2 });
        expect(refused.status).toBe(409);
        expect(refused.body.message ?? JSON.stringify(refused.body)).toMatch(/principal card/);

        await world.buy('payer', { plan_code: world.plans.big, price_id: world.prices.big });
        expect((await read('payer')).options.card).toEqual(expect.objectContaining({ provider: 'fake', chargeable: true }));
        expect((await choose('payer', { mode: 'top_up', pack_id: packId, threshold: 100, max_per_month: 11 })).status).toBe(400);
        expect((await choose('payer', { mode: 'top_up', pack_id: 999999999, threshold: 100, max_per_month: 2 })).status).toBe(400);
        expect((await choose('payer', { mode: 'overage', pack_id: packId, overage_limit: 100 })).status).toBe(409);
    });

    it('the top-up buys its pack when the credits are low, at most max_per_month times; a declined card pauses it until the retry', async () => {
        const before = await available('payer');
        const chosen = await choose('payer', { mode: 'top_up', pack_id: packId, threshold: before + 1, max_per_month: 2 });
        expect({ status: chosen.status, message: chosen.body.message }).toEqual(expect.objectContaining({ status: 200 }));
        expect(chosen.body.data.setting).toEqual(expect.objectContaining({ mode: 'top_up', is_active: true, threshold: before + 1, max_per_month: 2, charges_this_month: 0 }));

        expect(await autoPayService().runMaintenance()).toBe(1);
        expect(await available('payer')).toBe(before + 500);
        const [bought] = await autoPayments('payer');
        expect(bought).toEqual(expect.objectContaining({ purpose: 'credit_pack', status: 'succeeded', amount: '150' }));
        expect((await read('payer')).setting).toEqual(expect.objectContaining({ charges_this_month: 1, charging: false, paused: false }));
        // Not low any more: nothing more
        expect(await autoPayService().runMaintenance()).toBe(0);

        // Always low: one more purchase and the month is full
        await choose('payer', { mode: 'top_up', pack_id: packId, threshold: 1_000_000, max_per_month: 2 });
        expect(await autoPayService().runMaintenance()).toBe(1);
        expect(await autoPayService().runMaintenance()).toBe(0);
        expect(await autoPayments('payer')).toHaveLength(2);

        // A declined card: it pauses (the payer is told) and the retry pays once the card works
        await choose('payer', { mode: 'top_up', pack_id: packId, threshold: 1_000_000, max_per_month: 3 });
        await setCard('payer', FAKE_TOKENS.DECLINE);
        await autoPayService().runMaintenance();
        const paused = (await read('payer')).setting;
        expect(paused).toEqual(expect.objectContaining({ paused: true, charging: false }));
        expect(paused.pause_reason).toContain('failed');
        expect(await autoPayService().runMaintenance()).toBe(0);
        const failedAgain = await world.api().post('/me/credits/auto-pay/retry').set(world.as('payer'));
        expect(reason(failedAgain)).toEqual({ status: 402, reason: 'insufficient_credits' });
        await setCard('payer', FAKE_TOKENS.SUCCESS);
        const funds = await available('payer');
        const retried = await world.api().post('/me/credits/auto-pay/retry').set(world.as('payer'));
        expect(retried.status).toBe(200);
        expect(retried.body.data.payment).toEqual(expect.objectContaining({ status: 'succeeded', amount: 150 }));
        expect(retried.body.data.auto_pay.setting.paused).toBe(false);
        expect(await available('payer')).toBe(funds + 500);
        expect(reason(await world.api().post('/me/credits/auto-pay/retry').set(world.as('payer')))).toEqual({ status: 404, reason: null });

        const off = await world.api().delete('/me/credits/auto-pay').set(world.as('payer'));
        expect(off.body.data.setting.is_active).toBe(false);
        expect(await autoPayService().runMaintenance()).toBe(0);
    });

    it('the overage lends what a call misses up to the limit, charges a pack per tranche and the rest when the month ends; a failed charge pauses the AI', async () => {
        config.CREDITS.OVERAGE.ENABLED = true;
        await world.buy('over', { plan_code: planCode, price_id: priceId });
        const options = (await read('over')).options;
        expect(options.overage).toEqual(expect.objectContaining({ available: true, plan_max: 1000 }));
        expect(reason(await choose('over', { mode: 'overage', pack_id: packId, overage_limit: 2000 }))).toEqual({ status: 400, reason: null });
        const chosen = await choose('over', { mode: 'overage', pack_id: packId, overage_limit: 600 });
        expect(chosen.status).toBe(200);
        expect(chosen.body.data.setting).toEqual(expect.objectContaining({ mode: 'overage', overage_limit: 600, owed: 0, max_loss_usd: expect.any(Number) }));

        const owner = organizationOwner(world.orgs.over);
        const use = async (credits: number) => {
            const held = await creditService().reserve(owner, credits, 'test', null);
            await creditService().settle(held.id, credits, 'test', null);
        };
        // 300 more than the wallet has: lent, and owed
        const had = await available('over');
        await use(had + 300);
        expect((await read('over')).setting.owed).toBe(300);
        // Past the limit: nothing is lent
        await expect(creditService().reserve(owner, 400, 'test', null)).rejects.toMatchObject({ code: 'insufficient_credits' });
        // Not a whole pack yet, and the month did not end: nothing is charged
        expect(await autoPayService().runMaintenance()).toBe(0);

        // The month of the debt ended: the 300 are charged at the price of the pack (300 x 150 / 500 = 90)
        await world.sql("UPDATE credit_auto_pay SET owed_since = '2026-01' WHERE pack_id = ? AND mode = 'overage'", [packId]);
        expect(await autoPayService().runMaintenance()).toBe(1);
        expect((await autoPayments('over')).map(row => [row.purpose, row.status, row.amount])).toEqual([['credit_overage', 'succeeded', '90']]);
        expect((await read('over')).setting).toEqual(expect.objectContaining({ owed: 0, paused: false }));

        // A tranche: the debt reached the credits of the pack (550): one pack is charged, 50 stay owed
        await use(550);
        expect(await autoPayService().runMaintenance()).toBe(1);
        expect((await autoPayments('over')).map(row => [row.purpose, row.amount])).toEqual([['credit_overage', '90'], ['credit_overage', '150']]);
        expect((await read('over')).setting.owed).toBe(50);

        // The card is declined at the end of the month: the AI is paused until the retry pays
        await setCard('over', FAKE_TOKENS.DECLINE);
        await world.sql("UPDATE credit_auto_pay SET owed_since = '2026-01' WHERE pack_id = ? AND mode = 'overage'", [packId]);
        await autoPayService().runMaintenance();
        expect((await read('over')).setting).toEqual(expect.objectContaining({ paused: true, owed: 50 }));
        await expect(creditService().reserve(owner, 1, 'test', null)).rejects.toMatchObject({ code: 'payment_failed' });
        await setCard('over', FAKE_TOKENS.SUCCESS);
        const retried = await world.api().post('/me/credits/auto-pay/retry').set(world.as('over'));
        expect(retried.status).toBe(200);
        expect(retried.body.data.payment).toEqual(expect.objectContaining({ status: 'succeeded', amount: 15 }));
        expect(retried.body.data.auto_pay.setting).toEqual(expect.objectContaining({ owed: 0, paused: false }));
        await use(10);
        // The ledger says what was lent
        const lent = await world.sql("SELECT SUM(amount) AS lent FROM credit_ledger WHERE type = 'overage' AND wallet_id IN (SELECT id FROM credit_wallets WHERE owner_id = ?)", [world.orgs.over]);
        expect(Number(lent[0].lent)).toBe(300 + 550 + 10);
    });
});
