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
    3.1.22 end to end, multi-tenant: the catalog of agents (GET /ai/agents), the sample agent "app-task" that uses
    the tools of the app as its person (reading runs alone; inviting a member pauses with the exact call, and only an
    approval invites), the cap of credits of one run (it pauses before the call that would pass it and goes on with a
    higher one), the retry of a failed run (its finished steps are not done nor charged again) and the rules of the
    company on the input of a run. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant, with the module credits
config.TENANCY.MODE = 'multi';
config.MODULES.credits = true;
const run = newRunId();
const MODEL = `fake-${run}`;
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const FLAKY = `${run}-flaky`;

describeWithDb('e2e 3.1.22: the agents use the app (catalog, tools of the app, approvals, cap, retry, rules)', () => {
    let app: Express;
    const api = () => request(app);
    const fake = new FakeProvider({ model: MODEL });
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    let flakyFails = true;

    const start = (body: Record<string, unknown>) => api().post('/ai/runs').set(as('owner')).send(body);
    const runOf = async (id: string) => (await api().get(`/ai/runs/${id}`).set(as('owner'))).body.data;
    /** Starts [body], lets the worker run it and answers the run as it stopped. */
    async function startAndWork(body: Record<string, unknown>) {
        const started = await start(body);
        expect(started.status).toBe(200);
        await worker.runUntilIdle();
        return runOf(started.body.data.id);
    }
    async function continueAndWork(id: string, body: Record<string, unknown>) {
        const res = await api().post(`/ai/runs/${id}/continue`).set(as('owner')).send(body);
        expect(res.status).toBe(200);
        await worker.runUntilIdle();
        return runOf(id);
    }
    const invitationsOf = async (email: string) =>
        (await Database.getInstance()).query('SELECT id, role_code FROM organization_invitations WHERE organization_id = ? AND email = ?', [orgs.A, email]);

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        config.AI.AGENTS.EVENTS_POLL_MS = 50;
        resetAI();
        AIProviderFactory.useProvider(fake);
        app = await createApp();
        const ds = await Database.getInstance();
        await ds.query('INSERT INTO ai_credit_rates (provider, model, input_per_million, output_per_million) VALUES (?, ?, ?, ?)', ['fake', MODEL, 1_000_000, 1_000_000]);
        const user = await ds.getRepository(User).save(Object.assign(new User(), {
            email: emailOf('owner'), first_name: 'Ana', last_name: 'Ejemplo', password: await hashPassword(PASSWORD),
            role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
        }));
        ids.owner = String(user.id);
        tokens.owner = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('owner'), password: PASSWORD })).body.data.access_token;
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        const created = await api().post('/organization/add').set(as('owner')).send({ name: `Org A ${run}` });
        expect(created.status).toBe(200);
        orgs.A = created.body.data.id;
        const switched = await api().post('/me/organization').set(as('owner')).send({ organization_id: orgs.A });
        expect(switched.status).toBe(200);
        tokens.owner = switched.body.data.access_token;
        expect((await api().post(`/credits/wallets/organization/${orgs.A}/adjust`).set(as('root')).set('Idempotency-Key', `${run}-credits`)
            .send({ amount: 100000, reason: 'test credits' })).status).toBe(200);
        // A run that fails once after its first step (the retry must not do that step again)
        registerAgentRun({ name: FLAKY, readInput: (body: any) => body, describeInput: () => 'flaky',
            run: async (o) => {
                const first = await o.runAgent({ name: 'one', role: 'ONE', maxTokens: 50 }, 'x');
                if (flakyFails) {
                    flakyFails = false;
                    throw new Error('The service of the example is down');
                }
                return first.text;
            } });
    });

    afterAll(async () => {
        unregisterAgentRun(FLAKY);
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
            await ds.query('DELETE FROM ai_rules WHERE space IN (?)', [orgIds.map(id => `org:${id}`)]);
            await ds.query('DELETE FROM ai_stopped_questions WHERE space IN (?)', [orgIds.map(id => `org:${id}`)]);
            await ds.query('DELETE FROM organization_invitations WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.query('DELETE FROM ai_credit_rates WHERE model = ?', [MODEL]);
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

    beforeEach(() => fake.setHandler(() => 'Done.'));

    it('lists the agents of the catalog with their form, their cost and whether they ask for approval', async () => {
        const res = await api().get('/ai/agents').set(as('owner'));
        expect(res.status).toBe(200);
        const byName = Object.fromEntries(res.body.data.agents.map((agent: any) => [agent.name, agent]));
        expect(byName['app-task']).toEqual(expect.objectContaining({
            title: 'Do a task in the app', uses_app: true, asks_approval: true, estimate_credits: 10,
            fields: [expect.objectContaining({ name: 'task', kind: 'long_text', required: true, label: 'What should it do?', max: 2000 })],
        }));
        expect(byName['meeting-summary']).toEqual(expect.objectContaining({ title: 'Summarize a meeting', asks_approval: false }));
        // A run for the code only (no catalog) is not listed
        expect(byName[FLAKY]).toBeUndefined();
        expect(res.body.data.max_credits).toEqual({ default: 50, max: 100000 });
    });

    it('the approved call runs with exactly its arguments: the role of the invitation is the one approved', async () => {
        const email = emailOf('role');
        // A role the model made up never reaches the person (3.1.27): it is told which ones there are, and proposes one of them
        fake.reply({ toolCalls: [{ id: 'r-1', name: 'organization_invite', arguments: { email, role_code: 'no_such_role' } }] },
                   { toolCalls: [{ id: 'r-2', name: 'organization_invite', arguments: { email, role_code: 'CUSTOMER' } }] }, 'Invited as a customer.');
        const paused = await startAndWork({ agent: 'app-task', input: { task: `Invite ${email}` }, max_credits: 100000 });
        expect(JSON.stringify(fake.requests[fake.requests.length - 1].messages.slice(-1))).toContain('$.role_code');
        const tool = fake.requests[0].tools!.find(item => item.name === 'organization_invite')!;
        const roles = (tool.parameters.properties!.role_code as { enum: string[] }).enum;
        expect(roles).toContain('CUSTOMER');
        // Nobody is offered the roles of their own level or above
        expect(roles).not.toContain('org_owner');
        expect(paused.pause.detail.arguments).toEqual({ email, role_code: 'CUSTOMER' });
        // The role code of the body is also a filter of the list of invitations: it must go in the body, never in the query
        const done = await continueAndWork(paused.id, { approve: true });
        expect(done.status).toBe('completed');
        expect(await invitationsOf(email)).toEqual([expect.objectContaining({ role_code: 'CUSTOMER' })]);
    });

    it('app-task reads the members alone, pauses before inviting with the exact call, and invites only when approved', async () => {
        const email = emailOf('new');
        fake.reply({ toolCalls: [{ id: 'm-1', name: 'organization_members', arguments: {} }] },
                   { toolCalls: [{ id: 'i-1', name: 'organization_invite', arguments: { email } }] },
                   'I invited the new member.');
        // At these test prices a call holds hundreds of credits: a cap high enough to reach the approval
        const paused = await startAndWork({ agent: 'app-task', input: { task: `Invite ${email}` }, max_credits: 100000 });
        expect(paused.status).toBe('paused');
        expect(paused.pause).toEqual(expect.objectContaining({
            reason: 'approval',
            detail: expect.objectContaining({ tool: 'organization_invite', arguments: { email }, operation: 'POST /organization_invitation/add' }),
        }));
        expect(paused.max_credits).toBe(100000);
        // The model got the tools of the app the owner may use, never the ones of /ai nor the one that calls a model
        const offered = (fake.requests[fake.requests.length - 2].tools ?? []).map((tool: any) => tool.name);
        expect(offered).toEqual(expect.arrayContaining(['organization_members', 'organization_roles', 'organization_invite']));
        expect(offered).not.toContain('ai_chat');
        expect(offered).not.toContain('rag_ask');
        // The rules of the company go at the end of the system prompt of the agent
        expect(fake.requests[fake.requests.length - 1].system).toContain('The rules of the organization.');
        expect(await invitationsOf(email)).toHaveLength(0);

        const done = await continueAndWork(paused.id, { approve: true });
        expect(done.status).toBe('completed');
        expect(done.output).toBe('I invited the new member.');
        expect(await invitationsOf(email)).toHaveLength(1);
        // The token and the link of the invitation go only by email: never to the model nor to the steps of the run
        const toolMessage = JSON.stringify(fake.requests[fake.requests.length - 1].messages);
        expect(toolMessage).toContain(email);
        expect(toolMessage).not.toContain('accept_url');
        expect(toolMessage).not.toContain('"token"');
        expect(JSON.stringify((await api().get(`/ai/runs/${paused.id}`).set(as('owner'))).body.data.steps)).not.toContain('accept_url');
    });

    it('a rejected call of the app changes nothing', async () => {
        const email = emailOf('rejected');
        fake.reply({ toolCalls: [{ id: 'i-2', name: 'organization_invite', arguments: { email } }] }, 'I did not invite them.');
        const paused = await startAndWork({ agent: 'app-task', input: { task: `Invite ${email}` }, max_credits: 100000 });
        expect(paused.pause.reason).toBe('approval');
        const done = await continueAndWork(paused.id, { approve: false });
        expect(done.status).toBe('completed');
        expect(await invitationsOf(email)).toHaveLength(0);
    });

    it('a person asks for a change in the call that waits: nothing runs, the agent proposes it again with the change (3.1.27)', async () => {
        const email = emailOf('change');
        fake.reply({ toolCalls: [{ id: 'c-1', name: 'organization_invite', arguments: { email } }] },
                   { toolCalls: [{ id: 'c-2', name: 'organization_invite', arguments: { email, role_code: 'CUSTOMER' } }] }, 'I invited them as a customer.');
        const paused = await startAndWork({ agent: 'app-task', input: { task: `Invite ${email}` }, max_credits: 100000 });
        expect(paused.pause.detail.arguments).toEqual({ email });
        const refused = (body: Record<string, unknown>) => api().post(`/ai/runs/${paused.id}/continue`).set(as('owner')).send(body);
        expect((await refused({ approve: true, changes: 'as a customer' })).status).toBe(400);
        expect((await refused({ approve: false, changes: 'x'.repeat(1001) })).status).toBe(400);

        const again = await continueAndWork(paused.id, { approve: false, changes: 'Invite them as a customer' });
        expect(again.status).toBe('paused');
        expect(again.pause.detail.arguments).toEqual({ email, role_code: 'CUSTOMER' });
        expect(JSON.stringify(fake.requests[fake.requests.length - 1].messages)).toContain('Invite them as a customer');
        expect(await invitationsOf(email)).toHaveLength(0);

        const done = await continueAndWork(paused.id, { approve: true });
        expect(done).toEqual(expect.objectContaining({ status: 'completed', output: 'I invited them as a customer.' }));
        expect(await invitationsOf(email)).toHaveLength(1);
    });

    it('the same work asked twice is done once: 409 with the run that does it, unless the person wants both (3.1.27)', async () => {
        const body = { agent: 'meeting-summary', input: { notes: 'Luis orders the flour.' }, max_credits: 100000 };
        const first = await start(body);
        const second = await start(body);
        expect(second.status).toBe(409);
        expect(second.body.data).toEqual({ reason: 'same_run', run_id: first.body.data.id });
        const both = await start({ ...body, again: true });
        expect(both.status).toBe(200);
        await worker.runUntilIdle();
        expect((await runOf(both.body.data.id)).status).toBe('completed');
        // The one before ended: the same work may be asked again
        expect((await start(body)).status).toBe(200);
        await worker.runUntilIdle();
    });

    it('the cap of a run pauses it before the call that would pass it, and a higher cap lets it go on', async () => {
        const paused = await startAndWork({ agent: 'meeting-summary', input: { notes: 'Ana sends the quote on Friday.' }, max_credits: 1 });
        expect(paused.status).toBe('paused');
        expect(paused.pause).toEqual(expect.objectContaining({
            reason: 'budget', detail: { credits: 'run_cap', used: 0, cap: 1, needed: expect.any(Number) },
            actions: [{ action: 'continue', body: { max_credits: '...' } }, { action: 'close', body: null }],
        }));
        expect(paused.pause.message).toContain('cap of 1 credits');
        // The credits its next step holds: a client offers a cap that lets it go on
        expect(paused.pause.detail.needed).toBeGreaterThan(1);
        expect((await api().post(`/ai/runs/${paused.id}/continue`).set(as('owner')).send({})).status).toBe(400);
        const done = await continueAndWork(paused.id, { max_credits: 100000 });
        expect(done.status).toBe('completed');
        expect(done.max_credits).toBe(100000);
        expect(done.credits).toBeGreaterThan(0);
        // The summary is written in the language of the person, by name (a small model keeps English otherwise)
        expect(fake.requests[fake.requests.length - 1].system).toContain('Write the whole summary in English');
    });

    it('a failed run is retried without doing nor charging again its finished steps', async () => {
        const failed = await startAndWork({ agent: FLAKY, input: {}, max_credits: 100000 });
        expect(failed.status).toBe('failed');
        // 3.1.27: why, in words for a person; what the service said is only in the database and the log
        expect(failed.error).toEqual({ code: 'unexpected', message: 'Something went wrong and it could not end. Try again.' });
        expect(JSON.stringify(failed)).not.toContain('service of the example');
        const calls = fake.requests.length;
        const credits = failed.credits;
        expect((await api().post(`/ai/runs/${failed.id}/retry`).set(as('owner'))).status).toBe(200);
        await worker.runUntilIdle();
        const done = await runOf(failed.id);
        expect(done.status).toBe('completed');
        expect(done.error).toBeNull();
        expect(fake.requests.length).toBe(calls);
        expect(done.credits).toBe(credits);
        expect((await api().post(`/ai/runs/${failed.id}/retry`).set(as('owner'))).status).toBe(409);
    });

    it('a run whose input breaks the rules of the company is not started and shows in the questions stopped', async () => {
        expect((await api().put('/ai/rules').set(as('owner')).send({ only_work: false, competitors: ['Acme Bread'] })).status).toBe(200);
        const before = await (await Database.getInstance()).getRepository(AiRun).count({ where: { user_id: ids.owner } });
        const res = await start({ agent: 'meeting-summary', input: { notes: 'Is Acme Bread cheaper than us?' } });
        expect(res.status).toBe(422);
        expect(res.body.data).toEqual(expect.objectContaining({ reason: 'out_of_bounds', stopped: { rule: 'competitor', stage: 'question' } }));
        expect(typeof res.body.data.message).toBe('string');
        expect(res.body.data.message.length).toBeGreaterThan(0);
        expect(await (await Database.getInstance()).getRepository(AiRun).count({ where: { user_id: ids.owner } })).toBe(before);
        const stopped = await api().get('/ai/rules/stopped').set(as('owner'));
        expect(stopped.body.data.by_rule.competitor).toBe(1);
    });

    it('the check of the topic is the first thing the worker does: nobody waits for it, and out of bounds the run ends there', async () => {
        expect((await api().put('/ai/rules').set(as('owner')).send({ business: 'A bakery: bread and cakes.', competitors: [] })).status).toBe(200);
        const calls = fake.requests.length;
        fake.reply('{"about":"a tower","kind":"outside"}');
        const res = await start({ agent: 'meeting-summary', input: { notes: 'How tall is the Eiffel tower?' } });
        expect(res.status).toBe(200);
        // Started without a call to any model
        expect(fake.requests.length).toBe(calls);
        await worker.runUntilIdle();
        const run = await runOf(res.body.data.id);
        expect(run).toEqual(expect.objectContaining({ status: 'completed', close_reason: 'out_of_bounds', is_partial: false, credits: 0 }));
        expect(run.output).toMatch(/^I can only help with/);
        // One call, the check, and none of the agent
        expect(fake.requests.length).toBe(calls + 1);
        expect(JSON.stringify(fake.requests[calls].messages)).toContain('It is a task for an agent that works in the app of the company');
        const stopped = await api().get('/ai/rules/stopped').set(as('owner'));
        expect(stopped.body.data.by_rule.off_topic).toBe(1);

        // An obvious topic from outside is not even started
        const obvious = await start({ agent: 'meeting-summary', input: { notes: 'Who won the football world cup?' } });
        expect(obvious.status).toBe(422);
        expect(obvious.body.data).toEqual(expect.objectContaining({ reason: 'out_of_bounds', stopped: { rule: 'off_topic', stage: 'question' } }));
        expect(fake.requests.length).toBe(calls + 1);
        expect((await api().put('/ai/rules').set(as('owner')).send({ business: '', only_work: false, competitors: [] })).status).toBe(200);
    });

    it('the platform pays the check of the rules, up to its daily limit', async () => {
        const free = config.AI.RULES.CHECK.FREE_PER_DAY;
        const spent = async () => Number((await (await Database.getInstance()).query(
            "SELECT COALESCE(SUM(credits), 0) AS total FROM ai_usage WHERE user_id = ? AND purpose = 'chat:rules'", [ids.owner]))[0].total);
        expect((await api().put('/ai/rules').set(as('owner')).send({ business: 'A bakery: bread and cakes.' })).status).toBe(200);
        const before = await spent();
        expect(before).toBe(0);
        config.AI.RULES.CHECK.FREE_PER_DAY = 0;
        fake.reply('{"about":"a tower","kind":"outside"}');
        await start({ agent: 'meeting-summary', input: { notes: 'How tall is the Eiffel tower?' } });
        await worker.runUntilIdle();
        expect(await spent()).toBeGreaterThan(0);
        config.AI.RULES.CHECK.FREE_PER_DAY = free;
        expect((await api().put('/ai/rules').set(as('owner')).send({ business: '', only_work: false })).status).toBe(200);
    });

    it('without credits a run waits for them instead of failing, and goes on when there are (3.1.27)', async () => {
        const adjust = (amount: number, key: string) => api().post(`/credits/wallets/organization/${orgs.A}/adjust`).set(as('root'))
            .set('Idempotency-Key', `${run}-${key}`).send({ amount, reason: 'test credits' });
        const available = (await api().get('/me/credits').set(as('owner'))).body.data.available;
        expect((await adjust(-available, 'empty')).status).toBe(200);
        const paused = await startAndWork({ agent: 'meeting-summary', input: { notes: 'Eva calls the client.' }, max_credits: 100000 });
        expect(paused).toEqual(expect.objectContaining({ status: 'paused', error: null }));
        expect(paused.pause.reason).toBe('budget');
        expect((await adjust(100000, 'again')).status).toBe(200);
        expect((await continueAndWork(paused.id, {})).status).toBe('completed');
    });
});
