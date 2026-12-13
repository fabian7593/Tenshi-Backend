import ConfigManager from '@TenshiJS/config/ConfigManager';
import * as SystemNotice from '@TenshiJS/builtin/notification/utils/SystemNotice';
import { describeWithDb, newRunId } from '../support/testEnv';
import { MoneyWorld, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end (3.1.5), in multi-tenant mode: the monthly caps of the AI credits of a company.
      - every member sees its own cap; only who manages the billing sees and sets the caps of the company,
        of the roles below its level and the exceptions of people;
      - a role with a cap of 0 has no AI; an exception wins over the cap of its role;
      - a call that would pass the cap of the person, or of the whole company, is refused before anything
        is used: 402 with data.reason credit_cap and the exact cap; the person is told once;
      - nobody caps its own level or the levels above it.
    It only removes the rows it created.
*/

useMoneyWorldMode();
const config = ConfigManager.getInstance().getConfig();
config.MODULES.credits = true;
const run = newRunId();

describeWithDb('e2e: the monthly caps of the AI credits (company, role, person)', () => {
    let world: MoneyWorld;
    let notices: jest.SpyInstance;
    const own: Record<string, string> = {};
    let memberRole = '';

    const chat = (who: string) => world.api().post('/ai/chat').set(world.as(who)).send({ message: 'Hello' });
    const caps = async (who: string) => (await world.api().get('/me/credits/caps').set(world.as(who))).body.data;
    const setCap = (who: string, body: Record<string, unknown>) => world.api().put('/me/credits/caps').set(world.as(who)).send(body);

    beforeAll(async () => {
        world = await createMoneyWorld(run, ['boss', 'worker', 'helper']);
        notices = jest.spyOn(SystemNotice, 'noticeUsers').mockResolvedValue(1);
        Object.assign(own, world.orgs);
        // The worker and the helper join the company of the boss with the member role
        for (const who of ['worker', 'helper']) {
            expect((await world.api().post('/organization_member/add').set(world.as('boss')).send({ user_id: world.ids[who] })).status).toBe(200);
            world.orgs[who] = world.orgs.boss;
            await world.enter(who);
        }
        memberRole = (await world.sql('SELECT role_code FROM organization_members WHERE organization_id = ? AND user_id = ?', [world.orgs.boss, world.ids.worker]))[0].role_code;
        const given = await world.api().post(`/credits/wallets/organization/${world.orgs.boss}/adjust`).set(world.as('root'))
            .set('Idempotency-Key', world.newKey()).send({ amount: 100_000, reason: 'caps test' });
        expect(given.status).toBe(200);
    });

    afterAll(async () => {
        const orgs = [world.orgs.boss, own.worker, own.helper];
        const wallets = 'SELECT id FROM credit_wallets WHERE owner_id IN (?)';
        const users = Object.values(world.ids);
        await world.sql('DELETE FROM ai_messages WHERE conversation_id IN (SELECT id FROM ai_conversations WHERE user_id IN (?))', [users]);
        await world.sql('DELETE FROM ai_conversations WHERE user_id IN (?)', [users]);
        await world.sql('DELETE FROM ai_usage WHERE organization_id IN (?)', [orgs]);
        for (const table of ['credit_caps', 'credit_ledger', 'credit_lots', 'credit_reservations']) await world.sql(`DELETE FROM ${table} WHERE wallet_id IN (${wallets})`, [orgs]);
        await world.sql('DELETE FROM credit_wallets WHERE owner_id IN (?)', [orgs]);
        // Their own companies are removed too
        world.orgs.worker = own.worker;
        world.orgs.helper = own.helper;
        await world.close();
    });

    it('every member sees its cap; only who manages the billing sees and sets the caps of the company', async () => {
        const boss = await caps('boss');
        expect(boss).toEqual(expect.objectContaining({ enabled: true, wallet: { limit: null, used: 0 }, people: [] }));
        expect(boss.month).toBe(new Date().toISOString().slice(0, 7));
        // Only the roles below the level of the boss: the member role, never its own
        expect(boss.roles.map((role: any) => role.code)).toContain(memberRole);
        expect(boss.roles.map((role: any) => role.code)).not.toContain(config.TENANCY.OWNER_ROLE);

        expect(await caps('worker')).toEqual(expect.objectContaining({ mine: { limit: null, source: null, used: 0 }, wallet: null, roles: null, people: null }));
        expect((await setCap('worker', { scope: 'wallet', monthly_credits: 10 })).status).toBe(403);

        expect((await setCap('boss', { scope: 'team', monthly_credits: 10 })).status).toBe(400);
        expect((await setCap('boss', { scope: 'role', subject: memberRole, monthly_credits: -1 })).status).toBe(400);
        expect((await setCap('boss', { scope: 'role', subject: `nope-${run}`, monthly_credits: 10 })).status).toBe(404);
        // Nobody caps its own level (nor the levels above it)
        expect((await setCap('boss', { scope: 'role', subject: config.TENANCY.OWNER_ROLE, monthly_credits: 10 })).status).toBe(403);
        expect((await setCap('boss', { scope: 'user', subject: world.ids.boss, monthly_credits: 10 })).status).toBe(403);
    });

    it('a role without AI, an exception that wins over it, and a person that reaches its own cap', async () => {
        const noAI = await setCap('boss', { scope: 'role', subject: memberRole, monthly_credits: 0 });
        expect(noAI.status).toBe(200);
        expect(noAI.body.data.roles.find((role: any) => role.code === memberRole).monthly_credits).toBe(0);

        const refused = await chat('worker');
        expect(refused.status).toBe(402);
        expect(refused.body.data).toEqual(expect.objectContaining({ reason: 'credit_cap', cap: 'person', source: 'role', limit: 0, used: 0 }));
        expect(refused.body.data.resets_at).toMatch(/^\d{4}-\d{2}-01T00:00:00/);
        expect(await world.sql('SELECT id FROM credit_reservations WHERE user_id = ?', [world.ids.worker])).toEqual([]);
        // The worker is told once a month
        for (let i = 0; i < 40 && !notices.mock.calls.some(call => call[1]?.code === 'CREDITS_CAP_REACHED'); i++) await new Promise(r => setTimeout(r, 50));
        const told = notices.mock.calls.filter(call => call[1]?.code === 'CREDITS_CAP_REACHED');
        expect(told).toHaveLength(1);
        expect(told[0][0]).toEqual([world.ids.worker]);
        expect(told[0][1].texts.es.subject).toBe('Llegaste a tu tope mensual de créditos de IA');
        expect((await chat('worker')).status).toBe(402);
        expect(notices.mock.calls.filter(call => call[1]?.code === 'CREDITS_CAP_REACHED')).toHaveLength(1);

        // An exception wins over the cap of its role
        const exception = await setCap('boss', { scope: 'user', subject: world.ids.helper, monthly_credits: 100_000 });
        expect(exception.status).toBe(200);
        expect((await chat('helper')).status).toBe(200);
        const helperUsed = Number((await world.sql(
            "SELECT COALESCE(SUM(consumed), 0) AS used FROM credit_reservations WHERE user_id = ? AND status = 'settled'", [world.ids.helper]))[0].used);
        expect(helperUsed).toBeGreaterThan(0);
        expect((await caps('helper')).mine).toEqual({ limit: 100_000, source: 'user', used: helperUsed });
        const people = (await caps('boss')).people;
        expect(people).toEqual([expect.objectContaining({ user_id: world.ids.helper, monthly_credits: 100_000, used: helperUsed, role_code: memberRole })]);

        // Without the cap of the role the worker uses AI again; an exception just above what it used stops the next call
        expect((await setCap('boss', { scope: 'role', subject: memberRole, monthly_credits: null })).status).toBe(200);
        expect((await chat('worker')).status).toBe(200);
        const used = (await caps('worker')).mine.used;
        expect(used).toBeGreaterThan(0);
        expect((await setCap('boss', { scope: 'user', subject: world.ids.worker, monthly_credits: used + 1 })).status).toBe(200);
        const capped = await chat('worker');
        expect(capped.status).toBe(402);
        expect(capped.body.data).toEqual(expect.objectContaining({ reason: 'credit_cap', cap: 'person', source: 'user', limit: used + 1, used }));
    });

    it('the cap of the whole company stops everyone, and who pays is told', async () => {
        notices.mockClear();
        const used = (await caps('boss')).wallet.used;
        expect(used).toBeGreaterThan(0);
        expect((await setCap('boss', { scope: 'wallet', monthly_credits: used })).status).toBe(200);
        const refused = await chat('helper');
        expect(refused.status).toBe(402);
        expect(refused.body.data).toEqual(expect.objectContaining({ reason: 'credit_cap', cap: 'wallet', source: 'wallet', limit: used, used }));
        for (let i = 0; i < 40 && !notices.mock.calls.some(call => call[1]?.code === 'CREDITS_CAP_REACHED'); i++) await new Promise(r => setTimeout(r, 50));
        const told = notices.mock.calls.filter(call => call[1]?.code === 'CREDITS_CAP_REACHED');
        expect(told).toHaveLength(1);
        expect(told[0][0]).toEqual(expect.arrayContaining([world.ids.helper, world.ids.boss]));
        expect(told[0][1].payload).toEqual(expect.objectContaining({ cap: 'wallet', limit: used, used }));
        expect((await chat('boss')).status).toBe(402);

        // Removing it lets everyone go on (the boss has no cap of its own)
        expect((await setCap('boss', { scope: 'wallet', monthly_credits: null })).status).toBe(200);
        expect((await chat('boss')).status).toBe(200);
        expect((await caps('boss')).wallet.limit).toBeNull();
    });
});
