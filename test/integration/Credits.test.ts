import { DataSource, In, Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { schemaDiff } from '@TenshiJS/persistance/Setup';
import { AIClient } from '@TenshiJS/ai/AIClient';
import { AICreditsError, AIError } from '@TenshiJS/ai/AIErrors';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { DatabaseUsageRecorder } from '@TenshiJS/ai/usage/UsageRecorder';
import { useCreditMeter } from '@TenshiJS/ai/usage/CreditMeter';
import { AiUsage } from '@TenshiJS/ai/entities/AiUsage';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { Payment } from '@TenshiJS/entity/Payment';
import { Refund } from '@TenshiJS/entity/Refund';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { CreditService, setReservationCheck } from '@TenshiJS/credits/CreditService';
import { CreditOwner, organizationOwner, userOwner } from '@TenshiJS/credits/CreditOwner';
import { DatabaseCreditMeter } from '@TenshiJS/credits/DatabaseCreditMeter';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    B2 against MariaDB: the wallet, its insert-only ledger and its lots. 10 reservations at the same
    moment with credits for 3 give exactly 3; one period gives its credits once and they expire at
    its end; an AI call is charged what it used (its ai_usage row) and frees the rest, a failure
    frees everything and the job frees a reservation that never ended; refunds and adjustments never
    leave less than 0; and every wallet is the sum of its ledger. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the connection: the module credits (and its tables) is loaded in this process
config.MODULES.credits = true;
const run = newRunId();
const MODEL = `fake-${run}`;
const owner = (name: string) => userOwner(`${run}-${name}`);
let keySequence = 0;
const newKey = () => `${run}-key-${++keySequence}`;
const uniqueId = () => 1_000_000_000 + Math.floor(Math.random() * 1_000_000_000);

describeWithDb('AI credits in MariaDB (wallet, insert-only ledger, reservations, periods, refunds)', () => {
    let ds: DataSource;
    let credits: CreditService;
    const planIds: number[] = [];

    beforeAll(async () => {
        ds = await Database.getInstance(applicationEntities(config));
        credits = new CreditService();
        // 1 credit per token for the model of this run
        await ds.query('INSERT INTO ai_credit_rates (provider, model, input_per_million, output_per_million) VALUES (?, ?, ?, ?)', ['fake', MODEL, 1_000_000, 1_000_000]);
    });

    afterAll(async () => {
        useCreditMeter(null);
        setReservationCheck(null);
        config.CREDITS.ROLLOVER = false;
        const wallets = (await ds.getRepository(CreditWallet).find({ where: [{ owner_id: Like(`${run}-%`) }, { owner_id: Like(`org-${run}-%`) }] })).map(w => w.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await ds.query('DELETE FROM ai_credit_rates WHERE model LIKE ? OR provider LIKE ?', [`%${run}%`, `%${run}%`]);
        await ds.getRepository(AiUsage).delete({ user_id: Like(`${run}-%`) });
        if (planIds.length > 0) {
            await ds.query('DELETE FROM plan_credits WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plans WHERE id IN (?)', [planIds]);
        }
        getPlanCatalog().invalidate();
        await Database.closeConnection();
    });

    /** The wallet of [who] and its ledger: the wallet must be the sum of the ledger. */
    async function walletOf(who: CreditOwner) {
        const wallet = await ds.getRepository(CreditWallet).findOneByOrFail({ owner_type: who.type, owner_id: who.id });
        const rows = await ds.getRepository(CreditLedgerEntry).find({ where: { wallet_id: wallet.id }, order: { id: 'ASC' } });
        const sum = (list: CreditLedgerEntry[]) => list.reduce((total, row) => total + row.amount, 0);
        const holds = rows.filter(row => row.type === 'reserve' || row.type === 'release');
        expect(wallet.balance - wallet.reserved).toBe(sum(rows));
        expect(wallet.balance).toBe(sum(rows.filter(row => !holds.includes(row))));
        expect(wallet.reserved + sum(holds)).toBe(0);
        expect(wallet.balance - wallet.reserved).toBeGreaterThanOrEqual(0);
        const lots = await ds.getRepository(CreditLot).find({ where: { wallet_id: wallet.id } });
        expect(lots.reduce((total, lot) => total + lot.remaining, 0)).toBe(wallet.balance);
        return { wallet, rows, types: rows.map(row => `${row.type} ${row.amount}`) };
    }

    const give = (who: CreditOwner, amount: number, expiresAt: Date | null = null) => credits.grant(who, {
        type: 'grant', credits: amount, reason: 'test', reference: null, key: newKey(), expiresAt, paymentId: null, createdBy: null,
    });

    it('the tables are exactly the entities (the migration and the entities agree)', async () => {
        expect((await schemaDiff(ds)).up).toEqual([]);
        // The start seeded the default rate
        expect(Number((await ds.query("SELECT COUNT(*) AS n FROM ai_credit_rates WHERE provider = '*' AND model = '*'"))[0].n)).toBe(1);
    });

    it('10 reservations at the same moment with credits for 3 give exactly 3, and the balance never goes below 0', async () => {
        const who = owner('parallel');
        await give(who, 30);
        const answers = await Promise.allSettled(Array.from({ length: 10 }, () => credits.reserve(who, 10, 'chat', null)));
        expect(answers.filter(answer => answer.status === 'fulfilled')).toHaveLength(3);
        const refused = answers.filter((answer): answer is PromiseRejectedResult => answer.status === 'rejected');
        expect(refused).toHaveLength(7);
        expect(refused.every(answer => answer.reason.code === 'insufficient_credits')).toBe(true);
        const held = await walletOf(who);
        expect(held.wallet).toEqual(expect.objectContaining({ balance: 30, reserved: 30 }));

        // Each call used 4: charged 4, the other 6 freed
        for (const answer of answers.filter((item): item is PromiseFulfilledResult<CreditReservation> => item.status === 'fulfilled')) {
            expect(await credits.settle(answer.value.id, 4, 'chat', null)).toBe(4);
            // Settled again (the same call told twice): nothing more
            expect(await credits.settle(answer.value.id, 4, 'chat', null)).toBe(4);
        }
        const after = await walletOf(who);
        expect(after.wallet).toEqual(expect.objectContaining({ balance: 18, reserved: 0 }));
        expect(after.types.filter(type => type.startsWith('consume'))).toEqual(['consume -4', 'consume -4', 'consume -4']);
        expect((await credits.balanceOf(who)).available).toBe(18);
    });

    it('the same period twice gives its credits once; they expire when the period ends (or add up with CREDITS.ROLLOVER)', async () => {
        const { insertId } = await ds.query("INSERT INTO plans (code, name) VALUES (?, 'Credits plan')", [`credits-${run}`]);
        planIds.push(insertId);
        await ds.query("INSERT INTO plan_credits (plan_id, credit_type, credits) VALUES (?, 'ai', 100)", [insertId]);
        getPlanCatalog().invalidate();
        const who = owner('period');
        const end = new Date(Date.now() + 3_600_000);
        const event = (periodId: number) => ({
            periodId, subscriptionId: 1, planCode: `credits-${run}`, priceId: null, periodStart: new Date().toISOString(), periodEnd: end.toISOString(),
            owner: { type: 'user' as const, id: who.id }, userId: who.id, organizationId: null, context: {} as any,
        });
        const periodId = uniqueId();
        expect((await Promise.all([credits.grantPeriod(event(periodId)), credits.grantPeriod(event(periodId))])).sort()).toEqual([false, true]);
        expect(await credits.grantPeriod(event(periodId))).toBe(false);
        // A plan without credits gives nothing
        expect(await credits.grantPeriod({ ...event(uniqueId()), planCode: 'free' })).toBe(false);
        const once = await walletOf(who);
        expect(once.types).toEqual(['grant 100']);
        expect(once.rows[0]).toEqual(expect.objectContaining({ reference: `period:${periodId}`, idempotency_key: `period:${periodId}` }));
        expect((await credits.balanceOf(who)).expiringSoon).toEqual([{ credits: 100, expiresAt: expect.any(Date) }]);

        config.CREDITS.ROLLOVER = true;
        await credits.grantPeriod(event(uniqueId()));
        config.CREDITS.ROLLOVER = false;
        // When the period ends, only what is left of it expires (the credits that add up stay)
        const result = await credits.runMaintenance(new Date(end.getTime() + 1000));
        expect(result.expired).toBeGreaterThanOrEqual(100);
        const expired = await walletOf(who);
        expect(expired.types).toEqual(['grant 100', 'grant 100', 'expire -100']);
        expect(expired.wallet.balance).toBe(100);
    });

    it('3.1.3: a paid plan keeps up to rollover_max for the next period (a trial or a downgrade keeps nothing); an annual plan gets its credits every month', async () => {
        const DAY = 86_400_000;
        const now = Date.now();
        const code = `roll-${run}`;
        const { insertId: planId } = await ds.query("INSERT INTO plans (code, name) VALUES (?, 'Roll')", [code]);
        planIds.push(planId);
        await ds.query("INSERT INTO plan_credits (plan_id, credit_type, credits, rollover_max) VALUES (?, 'ai', 100, 60)", [planId]);
        const priceOf = async (interval: string, amount: number) => (await ds.getRepository(PlanPrice).save(Object.assign(new PlanPrice(),
            { plan_id: planId, currency: 'USD', interval, interval_count: 1, type: 'recurring', amount }))).id;
        const monthly = await priceOf('month', 1000);
        const yearly = await priceOf('year', 10000);
        getPlanCatalog().invalidate();
        const subscriptions: number[] = [];
        // A subscription of [who] whose period [start, end] gave its credits (billing.period_started)
        const subscribe = async (who: CreditOwner, price: number, status: string, start: Date, end: Date, current: [Date, Date]) => {
            const sub = await ds.getRepository(Subscription).save(Object.assign(new Subscription(), {
                user_id: who.id, plan_code: code, price_id: price, status, current_owner: who.id, tenant_id: null, current_period_start: current[0], current_period_end: current[1],
            }));
            subscriptions.push(sub.id);
            const { insertId: periodId } = await ds.query('INSERT INTO subscription_periods (subscription_id, owner_id, plan_code, price_id, period_start, period_end) VALUES (?, ?, ?, ?, ?, ?)',
                [sub.id, who.id, code, price, start, end]);
            await credits.grantPeriod({ periodId, subscriptionId: sub.id, planCode: code, priceId: price, periodStart: start.toISOString(), periodEnd: end.toISOString(),
                                        owner: { type: 'user', id: who.id }, userId: who.id, organizationId: null, context: {} as any });
            return periodId;
        };
        try {
            // A month that ends now, 30 used: 60 of the 70 left pass to the next month, 10 expire
            const who = owner('roll');
            const ended = new Date(now - 1000);
            await subscribe(who, monthly, 'active', new Date(now - 30 * DAY), ended, [ended, new Date(now + 30 * DAY)]);
            await credits.settle((await credits.reserve(who, 30, 'chat', null)).id, 30, 'chat', null);
            await credits.runMaintenance(new Date(now));
            const kept = await walletOf(who);
            expect(kept.wallet.balance).toBe(60);
            expect(kept.types.slice(-1)).toEqual(['expire -10']);
            expect(kept.rows[kept.rows.length - 1].reason).toBe('the period of these credits ended (60 passed to the next period)');
            const carried = await ds.getRepository(CreditLot).find({ where: { wallet_id: kept.wallet.id, source: 'rollover' } });
            expect(carried).toEqual([expect.objectContaining({ credits: 60, remaining: 60 })]);
            expect(carried[0].expires_at!.getTime()).toBeGreaterThan(now + 29 * DAY);
            // The plan went down: what it kept is lost
            expect(await credits.forfeitRollover(who, 'the plan went down')).toBe(60);
            expect((await walletOf(who)).wallet.balance).toBe(0);

            // A free trial keeps nothing
            const trial = owner('roll-trial');
            await subscribe(trial, monthly, 'trialing', new Date(now - 14 * DAY), ended, [ended, new Date(now + 30 * DAY)]);
            await credits.runMaintenance(new Date(now));
            expect((await walletOf(trial)).types).toEqual(['grant 100', 'expire -100']);

            // An annual plan 40 days in: the first month passed (60 kept, 40 expired) and the second month gave its 100
            const annual = owner('roll-annual');
            const began = new Date(now - 40 * DAY);
            const periodId = await subscribe(annual, yearly, 'active', began, new Date(began.getTime() + 365 * DAY), [began, new Date(began.getTime() + 365 * DAY)]);
            await credits.runMaintenance(new Date(now));
            const year = await walletOf(annual);
            expect(year.wallet.balance).toBe(160);
            expect(year.rows.map(row => row.idempotency_key)).toEqual(expect.arrayContaining([`period:${periodId}`, `period:${periodId}:m1`]));
            await credits.runMaintenance(new Date(now));
            expect((await walletOf(annual)).wallet.balance).toBe(160);
        } finally {
            await ds.query('DELETE FROM subscription_periods WHERE subscription_id IN (?)', [subscriptions.length > 0 ? subscriptions : [0]]);
            await ds.query('DELETE FROM subscriptions WHERE id IN (?)', [subscriptions.length > 0 ? subscriptions : [0]]);
            await ds.query('DELETE FROM plan_prices WHERE plan_id = ?', [planId]);
        }
    });

    it('an AI call is charged what it used (its ai_usage row) and frees the rest; a failure frees everything; not enough credits: no call', async () => {
        useCreditMeter(new DatabaseCreditMeter(credits));
        const who = owner('ai');
        // 3.1.2: the hold is the worst case (124 here: 34 bytes, 16 for the message, 64 for the call and 10 of output)
        await give(who, 200);
        const fake = new FakeProvider({ model: MODEL, replies: [{ text: 'ok', usage: { inputTokens: 3, outputTokens: 2 } }, { error: new AIError('timeout', 'slow') }] });
        const client = new AIClient(fake, { profile: 'x', recorder: new DatabaseUsageRecorder(), maxOutputTokens: 10 });
        await client.chat({ messages: [{ role: 'user', content: 'hi' }] }, { purpose: 'chat', userId: who.id });
        const used = await walletOf(who);
        expect(used.wallet).toEqual(expect.objectContaining({ balance: 195, reserved: 0 }));
        expect(used.types).toEqual(['grant 200', expect.stringMatching(/^reserve -\d+$/), expect.stringMatching(/^release \d+$/), 'consume -5']);
        const consume = used.rows[3];
        expect(consume.reason).toBe(`chat fake/${MODEL}`);
        const usageId = Number(String(consume.reference).replace('ai_usage:', ''));
        expect(await ds.getRepository(AiUsage).findOneByOrFail({ id: usageId })).toEqual(expect.objectContaining({ input_tokens: 3, output_tokens: 2, user_id: who.id }));

        await expect(client.chat({ messages: [{ role: 'user', content: 'hi' }] }, { purpose: 'chat', userId: who.id })).rejects.toThrow('slow');
        const failed = await walletOf(who);
        expect(failed.wallet).toEqual(expect.objectContaining({ balance: 195, reserved: 0 }));
        expect(failed.types.slice(-2)).toEqual([expect.stringMatching(/^reserve /), expect.stringMatching(/^release /)]);

        const poor = new FakeProvider({ model: MODEL });
        await expect(new AIClient(poor, { profile: 'x', maxOutputTokens: 10 }).chat({ messages: [] }, { purpose: 'chat', userId: owner('poor').id }))
            .rejects.toBeInstanceOf(AICreditsError);
        expect(poor.requests).toHaveLength(0);
        useCreditMeter(null);
    });

    it('a reservation that never ended is freed by the job; what is held never expires under it; a late settle never goes below 0', async () => {
        const who = owner('orphan');
        const end = new Date(Date.now() + 60_000);
        await give(who, 20, end);
        const orphan = await credits.reserve(who, 15, 'agent:step', 'run-1');
        // The period ends while 15 are held: only the 5 that are free expire
        const later = new Date(end.getTime() + 1000);
        await ds.query('UPDATE credit_reservations SET expires_at = ? WHERE id = ?', [new Date(later.getTime() + 3_600_000), orphan.id]);
        await credits.runMaintenance(later);
        expect((await walletOf(who)).wallet).toEqual(expect.objectContaining({ balance: 15, reserved: 15 }));

        // The process died: after CREDITS.RESERVATION_MINUTES the job frees it, then the rest of the period expires
        const result = await credits.runMaintenance(new Date(later.getTime() + 2 * 3_600_000));
        expect(result.released).toBeGreaterThanOrEqual(1);
        expect(await ds.getRepository(CreditReservation).findOneByOrFail({ id: orphan.id })).toEqual(expect.objectContaining({ status: 'expired' }));
        const freed = await walletOf(who);
        expect(freed.wallet).toEqual(expect.objectContaining({ balance: 0, reserved: 0 }));
        expect(freed.types).toEqual(['grant 20', 'reserve -15', 'expire -5', 'release 15', 'expire -15']);
        expect(await credits.release(orphan.id, 'released')).toBe(false);

        // The call ends after all: what it used is charged only if it is available (never below 0)
        expect(await credits.settle(orphan.id, 7, 'late', null)).toBe(0);
        await give(who, 3);
        const late = await credits.reserve(who, 1, 'chat', null);
        expect(await credits.settle(late.id, 50, 'chat', null)).toBe(3);
        expect((await walletOf(who)).wallet).toEqual(expect.objectContaining({ balance: 0, reserved: 0 }));
        await expect(credits.settle(999_999_999, 1, 'x', null)).rejects.toThrow(/does not exist/);
    });

    it('the F1 hook sees the wallet before every reservation and can stop the call', async () => {
        const who = owner('hook');
        await give(who, 10);
        const seen: any[] = [];
        setReservationCheck((state) => {
            seen.push(state);
            if (state.amount > 5) throw new Error('paused at 90 %');
        });
        await credits.reserve(who, 2, 'agent:step', 'run-9');
        await expect(credits.reserve(who, 6, 'agent:step', 'run-9')).rejects.toThrow('paused');
        setReservationCheck(null);
        // The hook also gets the wallet (the pause reads what its period consumed)
        expect(seen[0]).toEqual({ owner: who, walletId: expect.any(Number), balance: 10, reserved: 0, available: 10, amount: 2, purpose: 'agent:step', runId: 'run-9', userId: null, usedBy: null });
        expect((await walletOf(who)).wallet.reserved).toBe(2);
    });

    it('an admin adjustment adds or takes credits once per key; never below 0; the same key with another request is refused', async () => {
        const who = owner('adjust');
        const key = newKey();
        const added = await credits.adjust(who, 40, 'goodwill', 'admin-1', key);
        expect(added.created).toBe(true);
        expect(added.entry).toEqual(expect.objectContaining({ type: 'adjust', amount: 40, created_by: 'admin-1', reference: 'admin:admin-1' }));
        expect((await credits.adjust(who, 40, 'goodwill', 'admin-1', key)).created).toBe(false);
        await expect(credits.adjust(who, 41, 'goodwill', 'admin-1', key)).rejects.toThrow(expect.objectContaining({ code: 'idempotency_key_reused' }));
        expect((await credits.adjust(who, -15, 'mistake', 'admin-1', newKey())).entry.amount).toBe(-15);
        await expect(credits.adjust(who, -26, 'too much', 'admin-1', newKey())).rejects.toThrow(expect.objectContaining({ code: 'below_zero' }));
        const wallet = await walletOf(who);
        expect(wallet.types).toEqual(['adjust 40', 'adjust -15']);
        expect((await credits.history(who, 1, 1)).total).toBe(2);
        expect(await credits.history(owner('nobody'), 1, 10)).toEqual({ rows: [], total: 0 });
        expect(await credits.balanceOf(owner('nobody'))).toEqual({ balance: 0, reserved: 0, available: 0, total: 0, expiringSoon: [] });
    });

    it('a refund of a pack takes back its share, only what is left unused of that pack, once per refund', async () => {
        const who = owner('refund');
        const paymentId = uniqueId();
        const payment = Object.assign(new Payment(), { id: paymentId, amount: 1000, user_id: who.id, organization_id: null });
        // A period (expires first) and a pack of 100
        await give(who, 10, new Date(Date.now() + 3_600_000));
        await credits.grant(who, { type: 'purchase', credits: 100, reason: 'pack 1', reference: `payment:${paymentId}`, key: `payment:${paymentId}`, expiresAt: null, paymentId, createdBy: null });
        // 40 are used: the 10 of the period first, then 30 of the pack
        const call = await credits.reserve(who, 40, 'chat', null);
        await credits.settle(call.id, 40, 'chat', null);
        // Half of the payment refunded: half of the pack (50), and 70 are left of it
        expect(await credits.takeBackPurchase(payment, Object.assign(new Refund(), { id: uniqueId(), amount: 500 }))).toBe(50);
        // The rest refunded: only the 20 left unused of the pack
        const last = Object.assign(new Refund(), { id: uniqueId(), amount: 500 });
        expect(await credits.takeBackPurchase(payment, last)).toBe(20);
        expect(await credits.takeBackPurchase(payment, last)).toBe(0);
        // A payment that never gave credits takes nothing back
        expect(await credits.takeBackPurchase(Object.assign(new Payment(), { id: uniqueId(), amount: 10 }), Object.assign(new Refund(), { id: uniqueId(), amount: 10 }))).toBe(0);
        const wallet = await walletOf(who);
        expect(wallet.types.filter(type => type.startsWith('refund'))).toEqual(['refund -50', 'refund -20']);
        expect(wallet.wallet.balance).toBe(0);
    });

    it('the rate of a model: its own row, else its provider with "*", else "*" with the model, else the default', async () => {
        const provider = `p-${run}`;
        await ds.query("INSERT INTO ai_credit_rates (provider, model, input_per_million, output_per_million) VALUES (?, '*', 2, 2), ('*', ?, 3, 3), (?, ?, 4, 4)",
            [provider, `m-${run}`, provider, `m-${run}`]);
        expect((await credits.repository.rateFor(provider, `m-${run}`)).inputPerMillion).toBe(4);
        expect((await credits.repository.rateFor(provider, 'other')).inputPerMillion).toBe(2);
        expect((await credits.repository.rateFor('other', `m-${run}`)).inputPerMillion).toBe(3);
        expect(await credits.repository.rateFor('other', 'other')).toEqual(expect.objectContaining({ cachedInputPerMillion: null }));
        await ds.query("UPDATE ai_credit_rates SET is_deleted = 1 WHERE provider = '*' AND model = '*'");
        try {
            await expect(credits.repository.rateFor('other', 'other')).rejects.toThrow(/no default rate/);
        } finally {
            await ds.query("UPDATE ai_credit_rates SET is_deleted = 0 WHERE provider = '*' AND model = '*'");
        }
    });

    it('two owners never share credits (an organization and its member are different wallets)', async () => {
        const org = organizationOwner(`org-${run}-a`);
        const member = owner('member');
        await give(org, 5);
        await expect(credits.reserve(member, 1, 'chat', null)).rejects.toThrow(expect.objectContaining({ code: 'insufficient_credits' }));
        const wallet = (await walletOf(org)).wallet;
        expect(wallet).toEqual(expect.objectContaining({ owner_type: 'organization', tenant_id: org.id, balance: 5 }));
        const rows = await ds.getRepository(CreditLedgerEntry).find({ where: { wallet_id: wallet.id } });
        expect(rows.every(row => row.tenant_id === org.id)).toBe(true);
    });
});
