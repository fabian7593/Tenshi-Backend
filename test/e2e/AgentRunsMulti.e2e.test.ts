import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { AiConversation, AiMessage, AiRun, AiRunStep, AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { registerAgentRun, unregisterAgentRun } from '@TenshiJS/ai/agents/AgentRuns';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    F1 in multi-tenant mode: a run of agents belongs to the organization it was started in. Its
    worker works inside that organization (its calls spend the credits of the organization), and the
    organization B never sees, follows, continues nor cancels a run of A, not even the same user from
    another organization. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant, with the module credits
config.TENANCY.MODE = 'multi';
config.MODULES.credits = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const AGENT = `${run}-ask`;

describeWithDb('e2e F1 multi-tenant: the runs of agents belong to the organization', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        config.AI.AGENTS.EVENTS_POLL_MS = 50;
        resetAI();
        AIProviderFactory.useProvider(new FakeProvider({ handler: (request) => `answer of ${request.messages[0].content}` }));
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ownerA', 'ownerB']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        for (const [who, org] of [['ownerA', 'A'], ['ownerB', 'B'], ['ownerA', 'A2']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
        }
        await switchTo('ownerB', orgs.B);
        await switchTo('ownerA', orgs.A);
        expect((await api().post(`/credits/wallets/organization/${orgs.A}/adjust`).set(as('root')).set('Idempotency-Key', `${run}-credits`)
            .send({ amount: 100000, reason: 'test credits' })).status).toBe(200);
        registerAgentRun({ name: AGENT, readInput: (body: any) => body, describeInput: () => 'ask first',
            run: async (o) => (await o.runAgent({ name: 'writer', role: 'W', maxTokens: 50 }, await o.askUser('Which customer?'))).text });
    });

    afterAll(async () => {
        unregisterAgentRun(AGENT);
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        const runs = await ds.getRepository(AiRun).find({ where: { user_id: In(userIds) } });
        if (runs.length > 0) {
            await ds.getRepository(AiRunStep).delete({ run_id: In(runs.map(r => r.id)) });
            for (const item of runs) await ds.query('DELETE FROM jobs WHERE type = ? AND payload LIKE ?', ['ai.run', `%${item.id}%`]);
            await ds.getRepository(AiRun).delete({ id: In(runs.map(r => r.id)) });
        }
        const conversations = await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } });
        if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations.map(c => c.id)) });
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In([...orgIds, ...userIds]) } })).map(w => w.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        if (orgIds.length > 0) {
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        config.AI.AGENTS.EVENTS_POLL_MS = 500;
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('the organization B never sees, follows, continues nor cancels a run of A; the same user in another organization neither', async () => {
        const started = await api().post('/ai/runs').set(as('ownerA')).send({ agent: AGENT, input: {} });
        expect(started.status).toBe(200);
        const id = started.body.data.id;
        await worker.runUntilIdle();
        expect((await api().get(`/ai/runs/${id}`).set(as('ownerA'))).body.data.pause.reason).toBe('user');
        const ds = await Database.getInstance();
        expect((await ds.getRepository(AiRun).findOneByOrFail({ id })).tenant_id).toBe(orgs.A);
        expect((await ds.getRepository(AiConversation).findOneByOrFail({ id: started.body.data.conversation_id })).tenant_id).toBe(orgs.A);

        expect((await api().get(`/ai/runs/${id}`).set(as('ownerB'))).status).toBe(404);
        expect((await api().get(`/ai/runs/${id}/events`).set(as('ownerB'))).status).toBe(404);
        expect((await api().post(`/ai/runs/${id}/continue`).set(as('ownerB')).send({ answer: 'B' })).status).toBe(404);
        expect((await api().post(`/ai/runs/${id}/cancel`).set(as('ownerB'))).status).toBe(404);
        expect((await api().post(`/ai/runs/${id}/close`).set(as('ownerB'))).status).toBe(404);
        expect((await api().get('/ai/runs').set(as('ownerB'))).body.data).toEqual([]);
        // The same user, now in its other organization: the run of A does not exist there
        await switchTo('ownerA', orgs.A2);
        expect((await api().get(`/ai/runs/${id}`).set(as('ownerA'))).status).toBe(404);
        expect((await api().post(`/ai/runs/${id}/continue`).set(as('ownerA')).send({ answer: 'ACME' })).status).toBe(404);
        expect((await api().get('/ai/runs').set(as('ownerA'))).body.data).toEqual([]);
        expect((await api().get(`/ai/conversations/${started.body.data.conversation_id}`).set(as('ownerA'))).status).toBe(404);

        // Back in A: it goes on, and its worker spends the credits of A
        await switchTo('ownerA', orgs.A);
        const before = (await api().get('/me/credits').set(as('ownerA'))).body.data.available;
        expect((await api().post(`/ai/runs/${id}/continue`).set(as('ownerA')).send({ answer: 'ACME' })).status).toBe(200);
        await worker.runUntilIdle();
        const done = (await api().get(`/ai/runs/${id}`).set(as('ownerA'))).body.data;
        expect(done).toEqual(expect.objectContaining({ status: 'completed', output: 'answer of ACME' }));
        expect(done.credits).toBeGreaterThan(0);
        expect((await api().get('/me/credits').set(as('ownerA'))).body.data.available).toBe(before - done.credits);
        expect((await api().get('/me/credits').set(as('ownerB'))).body.data.available).toBe(0);
        expect((await api().get('/ai/runs').set(as('ownerA'))).body.data.map((r: any) => r.id)).toEqual([id]);
    });

    it('3.1.1: each AI call keeps its organization and its credits; the owner sees the usage of the organization, a member and B do not', async () => {
        // The calls of the run of the test above were made in A by ownerA, and charged to A
        const ds = await Database.getInstance();
        const rows = await ds.getRepository(AiUsage).find({ where: { user_id: ids.ownerA } });
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every(row => row.organization_id === orgs.A)).toBe(true);
        expect(rows.reduce((sum, row) => sum + row.credits, 0)).toBeGreaterThan(0);

        const byUser = await api().get('/ai/usage/summary?scope=organization&group_by=user').set(as('ownerA'));
        expect(byUser.status).toBe(200);
        expect(byUser.body.data).toEqual(expect.objectContaining({ scope: 'organization', group_by: 'user' }));
        expect(byUser.body.data.rows).toEqual([expect.objectContaining({ key: ids.ownerA, label: 'Ana Ejemplo ownerA', calls: rows.length })]);
        expect(byUser.body.data.totals.credits).toBe(rows.reduce((sum, row) => sum + row.credits, 0));
        // The customers never see the dollars, nor the models while AI.USAGE.CUSTOMERS_SEE is "tiers"
        expect(JSON.stringify(byUser.body.data)).not.toContain('cost_usd');
        expect((await api().get('/ai/usage/summary?group_by=model').set(as('ownerA'))).status).toBe(403);
        const ownRows = (await api().get('/ai/usage').set(as('ownerA'))).body.data.rows;
        expect(ownRows[0]).toEqual(expect.objectContaining({ organization_id: orgs.A, credits: expect.any(Number) }));
        expect(ownRows[0]).not.toHaveProperty('model');
        expect(ownRows[0]).not.toHaveProperty('cost_usd');

        // B, with the same permission in its own organization, sees nothing of A; nobody but the platform sees every organization
        const ofB = await api().get('/ai/usage/summary?scope=organization').set(as('ownerB'));
        expect(ofB.status).toBe(200);
        expect(ofB.body.data.totals.calls).toBe(0);
        expect((await api().get('/ai/usage/summary?scope=platform').set(as('ownerA'))).status).toBe(403);
        const platform = await api().get('/ai/usage/summary?scope=platform&group_by=organization').set(as('root'));
        expect(platform.status).toBe(200);
        expect(platform.body.data.rows).toEqual(expect.arrayContaining([expect.objectContaining({ key: orgs.A, label: `Org A ${run}`, cost_usd: expect.any(Number) })]));
        // 3.2.5: the platform's own use (an exam: no organization, no person) is never charged, but says what it would cost
        await ds.getRepository(AiUsage).save({ user_id: null, organization_id: null, purpose: 'agent:exam', operation: 'chat', provider: 'fake',
            model: `exam-${run}`, profile: 'default', input_tokens: 1_000_000, output_tokens: 100_000, total_tokens: 1_100_000, cost_usd: 0, credits: 0,
            latency_ms: 1, status: 'ok' });
        const own = (await api().get('/ai/usage/summary?scope=platform&group_by=organization').set(as('root'))).body.data.rows
            .find((row: any) => row.key === null);
        expect(own).toEqual(expect.objectContaining({ label: null, credits_equivalent: expect.any(Number) }));
        expect(own.credits_equivalent).toBeGreaterThan(0);
        expect(platform.body.data.rows.filter((row: any) => row.key !== null).every((row: any) => !('credits_equivalent' in row))).toBe(true);

        // A plain member of A uses the AI but does not see the usage of the whole organization
        await ds.query("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)",
            [orgs.A, ids.ownerB, config.TENANCY.MEMBER_ROLE, ids.ownerA]);
        await switchTo('ownerB', orgs.A);
        const denied = await api().get('/ai/usage/summary?scope=organization').set(as('ownerB'));
        expect(denied.status).toBe(403);
        const mine = await api().get('/ai/usage/summary').set(as('ownerB'));
        expect(mine.status).toBe(200);
        expect(mine.body.data.totals.calls).toBe(0);
    });
});
