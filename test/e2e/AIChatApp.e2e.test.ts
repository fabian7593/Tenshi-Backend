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
import { AiConversation, AiMessage, AiModelExam, AiRun, AiRunStep, AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { agentModelService, examineNewModels, resetAgentModels } from '@TenshiJS/ai/agents/exam/AgentModels';
import { EXAM_VERSION, examTasks } from '@TenshiJS/ai/agents/exam/ExamTasks';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.1.23 end to end, multi-tenant: the chat uses the app (d28 to d31). What reads runs while the answer is made and the
    answer says which tools it used; what changes something waits in a run of agents that the person approves or rejects,
    and its answer enters the conversation. The company decides whether the AI uses the app and how far (ai.knowledge), the
    role of the person decides which tools, and a model that did not pass its exam only talks: the platform sees the exams
    and gives them again. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant, with the module credits
config.TENANCY.MODE = 'multi';
config.MODULES.credits = true;
const run = newRunId();
const MODEL = `fake-${run}`;
const EXAMINED = `exam-${run}`;
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const KNOWLEDGE = { sources: { mode: 'choice', default: true }, general: { mode: 'choice', default: true }, web: { mode: 'off' } };

describeWithDb('e2e 3.1.23: the chat uses the app, with a model that passed its exam', () => {
    let app: Express;
    const api = () => request(app);
    const fake = new FakeProvider({ model: MODEL });
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    let org = '';
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    const original = { provider: config.AI.PROVIDER, model: config.AI.MODEL, exam: { ...config.AI.AGENTS.EXAM }, events: config.AI.AGENTS.EVENTS_POLL_MS };

    const chat = (who: string, body: Record<string, unknown>) => api().post('/ai/chat').set(as(who)).send(body);
    const conversationOf = async (who: string, id: string) => (await api().get(`/ai/conversations/${id}`).set(as(who))).body.data;
    const appOf = async (who: string) => (await api().get('/ai/knowledge').set(as(who))).body.data.app;
    const writeApp = (rule: Record<string, unknown>) => api().put('/ai/knowledge').set(as('owner')).send({ ...KNOWLEDGE, app: rule });
    const offered = () => (fake.requests[fake.requests.length - 1].tools ?? []).map(tool => tool.name);
    const decide = async (who: string, id: string, approve: boolean) => {
        const res = await api().post(`/ai/runs/${id}/continue`).set(as(who)).send({ approve });
        expect(res.status).toBe(200);
        await worker.runUntilIdle();
    };
    const invitationsOf = async (email: string) =>
        (await Database.getInstance()).query('SELECT id FROM organization_invitations WHERE organization_id = ? AND email = ?', [org, email]);

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        resetAI();
        resetAgentModels();
        AIProviderFactory.useProvider(fake);
        app = await createApp();
        const ds = await Database.getInstance();
        await ds.query('INSERT INTO ai_credit_rates (provider, model, input_per_million, output_per_million) VALUES (?, ?, ?, ?)', ['fake', MODEL, 1_000_000, 1_000_000]);
        for (const who of ['owner', 'member']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        const created = await api().post('/organization/add').set(as('owner')).send({ name: `Org ${run}` });
        expect(created.status).toBe(200);
        org = created.body.data.id;
        await ds.query("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)",
            [org, ids.member, config.ROLES.CLIENT_ROLE, ids.owner]);
        for (const who of ['owner', 'member']) {
            const switched = await api().post('/me/organization').set(as(who)).send({ organization_id: org });
            expect(switched.status).toBe(200);
            tokens[who] = switched.body.data.access_token;
        }
        expect((await api().post(`/credits/wallets/organization/${org}/adjust`).set(as('root')).set('Idempotency-Key', `${run}-credits`)
            .send({ amount: 1_000_000, reason: 'test credits' })).status).toBe(200);
    }, 120000);

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const runs = await ds.getRepository(AiRun).find({ where: { user_id: In(userIds) } });
        if (runs.length > 0) {
            await ds.getRepository(AiRunStep).delete({ run_id: In(runs.map(r => r.id)) });
            for (const item of runs) await ds.query('DELETE FROM jobs WHERE type = ? AND payload LIKE ?', ['ai.run', `%${item.id}%`]);
            await ds.getRepository(AiRun).delete({ id: In(runs.map(r => r.id)) });
        }
        const exams = await ds.getRepository(AiModelExam).find({ where: { model: EXAMINED } });
        for (const exam of exams) await ds.query('DELETE FROM jobs WHERE type = ? AND idempotency_key = ?', ['ai.exam', `ai.exam:${exam.id}`]);
        await ds.getRepository(AiModelExam).delete({ model: EXAMINED });
        const conversations = await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } });
        if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations.map(c => c.id)) });
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ purpose: 'agent:exam', created_date: MoreThanOrEqual(startedAt) });
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In([org, ...userIds]) } })).map(w => w.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await ds.query('DELETE FROM ai_knowledge_policies WHERE space = ?', [`org:${org}`]);
        await ds.query('DELETE FROM organization_invitations WHERE organization_id = ?', [org]);
        await ds.query('DELETE FROM organization_members WHERE organization_id = ?', [org]);
        await ds.query('DELETE FROM organizations WHERE id = ?', [org]);
        await ds.query('DELETE FROM ai_credit_rates WHERE model = ?', [MODEL]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        Object.assign(config.AI, { PROVIDER: original.provider, MODEL: original.model });
        Object.assign(config.AI.AGENTS.EXAM, original.exam);
        resetAI();
        resetAgentModels();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    beforeEach(() => {
        fake.setHandler(() => 'Done.');
        resetRateLimitForTests();
    });

    it('what reads runs while it answers: the answer says which tools it used, and the conversation keeps it', async () => {
        expect(await appOf('owner')).toEqual({
            mode: 'choice', default: true, available: true, unavailable_reason: null, locked: false, value: true, level: 'approve',
            tiers: expect.objectContaining({ standard: true }),
        });
        fake.reply({ text: 'Let me look.', toolCalls: [{ id: 'm-1', name: 'organization_members', arguments: {} }] }, 'You are two.');
        const answer = await chat('owner', { message: 'Who is in my team?' });
        expect(answer.status).toBe(200);
        expect(answer.body.data).toEqual(expect.objectContaining({
            answer: 'You are two.', finish_reason: 'stop', run: null, tools: [{ name: 'organization_members', status: 'ok' }], knowledge: ['general', 'app'],
        }));
        // Two calls to the model, one answer with the credits of both
        expect(answer.body.data.credits).toBeGreaterThan(0);
        const [first, second] = fake.requests.slice(-2);
        expect(first.system).toContain('You can also use this application for the person');
        expect(first.system).toContain('English');
        // The search of the sources is not a tool of the chat: it already reads them when the person lets it
        expect(offered()).toEqual(expect.arrayContaining(['organization_members', 'organization_invite']));
        expect(offered().filter(name => name.startsWith('rag_') || name.startsWith('ai_'))).toEqual([]);
        expect(JSON.stringify(second.messages)).toContain(emailOf('member'));
        const kept = await conversationOf('owner', answer.body.data.conversation_id);
        expect(kept.messages).toHaveLength(2);
        expect(kept.messages[1]).toEqual(expect.objectContaining({ tools: [{ name: 'organization_members', status: 'ok' }], knowledge: ['general', 'app'] }));
        expect(kept.runs).toEqual([]);
        // Without the app the model has no tools
        fake.reply('Hello.');
        expect((await chat('owner', { message: 'Hi', app: false })).body.data).toEqual(expect.objectContaining({ tools: [], knowledge: ['general'] }));
        expect(offered()).toEqual([]);
        expect(fake.requests[fake.requests.length - 1].system).not.toContain('You can also use this application for the person');
    });

    it('a change waits in a run with the exact call; approved, it is made once and the answer enters the conversation', async () => {
        const email = emailOf('new');
        fake.reply({ toolCalls: [{ id: 'm-2', name: 'organization_members', arguments: {} }] },
                   { text: 'I will invite them.', toolCalls: [{ id: 'i-1', name: 'organization_invite', arguments: { email } }] });
        const asked = (await chat('owner', { message: `Invite ${email}` })).body.data;
        expect(asked).toEqual(expect.objectContaining({ finish_reason: 'awaiting_approval', message_id: null, tools: [{ name: 'organization_members', status: 'ok' }] }));
        expect(asked.run).toEqual(expect.objectContaining({
            name: 'chat', status: 'paused', conversation_id: asked.conversation_id,
            pause: expect.objectContaining({ reason: 'approval', detail: expect.objectContaining({ tool: 'organization_invite', arguments: { email }, texts: { role_code: expect.stringMatching(/^[A-Z][a-z]/) }, operation: 'POST /organization_invitation/add' }) }),
        }));
        expect(asked.run.credits).toBe(asked.credits);
        expect(await invitationsOf(email)).toHaveLength(0);
        // The conversation shows the question and the change that waits, with the run as it is now
        const waiting = await conversationOf('owner', asked.conversation_id);
        expect(waiting.messages.map((message: any) => message.kind)).toEqual(['message', 'run_pause']);
        expect(waiting.runs).toEqual([expect.objectContaining({ id: asked.run.id, status: 'paused' })]);
        // Another question meanwhile: the model is told that the change still waits, so it does not ask for it again
        fake.reply('It still waits for you.');
        await chat('owner', { message: 'Did you do it?', conversation_id: asked.conversation_id });
        expect(JSON.stringify(fake.requests[fake.requests.length - 1].messages)).toContain('organization_invite');

        fake.reply('I invited them.');
        await decide('owner', asked.run.id, true);
        expect(await invitationsOf(email)).toHaveLength(1);
        // It went on with the same instructions and what it had read; the answer has its tools and its credits
        const resumed = fake.requests[fake.requests.length - 1];
        expect(resumed.system).toContain('You can also use this application for the person');
        expect(JSON.stringify(resumed.messages)).toContain(emailOf('member'));
        const done = await conversationOf('owner', asked.conversation_id);
        const last = done.messages[done.messages.length - 1];
        expect(last).toEqual(expect.objectContaining({
            kind: 'message', content: 'I invited them.', run_id: asked.run.id, knowledge: ['app'],
            tools: [{ name: 'organization_members', status: 'ok' }, { name: 'organization_invite', status: 'ok' }],
        }));
        expect(last.credits).toBeGreaterThan(asked.credits);
        expect(done.runs).toEqual([expect.objectContaining({ status: 'completed' })]);
        // The run keeps what is needed to go on, never the texts of the system prompt
        const stored = await (await Database.getInstance()).getRepository(AiRun).findOneByOrFail({ id: asked.run.id });
        expect(stored.input).not.toContain('You can also');
        // It is a run like any other: it is in the page of the runs, and nobody starts it by its name
        expect((await api().get('/ai/runs').set(as('owner'))).body.data.map((item: any) => item.id)).toContain(asked.run.id);
        expect((await api().post('/ai/runs').set(as('owner')).send({ agent: 'chat', input: {} })).status).toBe(400);
        expect((await api().get('/ai/agents').set(as('owner'))).body.data.agents.map((agent: any) => agent.name)).not.toContain('chat');
    });

    it('a rejected change is not made, and the model says so', async () => {
        const email = emailOf('rejected');
        fake.reply({ toolCalls: [{ id: 'i-2', name: 'organization_invite', arguments: { email } }] });
        const asked = (await chat('owner', { message: `Invite ${email}` })).body.data;
        fake.reply('I did not invite them.');
        await decide('owner', asked.run.id, false);
        expect(await invitationsOf(email)).toHaveLength(0);
        const done = await conversationOf('owner', asked.conversation_id);
        expect(done.messages[done.messages.length - 1].content).toBe('I did not invite them.');
    });

    it('a change asked in the approval stays in the conversation, and the new proposal waits there (3.1.27)', async () => {
        const email = emailOf('changed');
        fake.reply({ toolCalls: [{ id: 'i-31', name: 'organization_invite', arguments: { email } }] });
        const asked = (await chat('owner', { message: `Invite ${email}` })).body.data;
        fake.reply({ toolCalls: [{ id: 'i-32', name: 'organization_invite', arguments: { email, role_code: 'CUSTOMER' } }] });
        expect((await api().post(`/ai/runs/${asked.run.id}/continue`).set(as('owner')).send({ approve: false, changes: 'as a customer' })).status).toBe(200);
        await worker.runUntilIdle();
        const waiting = await conversationOf('owner', asked.conversation_id);
        expect(waiting.runs).toEqual([expect.objectContaining({ status: 'paused', pause: expect.objectContaining({ detail: expect.objectContaining({ arguments: { email, role_code: 'CUSTOMER' } }) }) })]);
        expect(JSON.stringify(waiting.messages)).toContain('as a customer');
        expect(await invitationsOf(email)).toHaveLength(0);
        fake.reply('I did not invite them.');
        await decide('owner', asked.run.id, false);
    });

    it('a second request like the first: the model sees what it really did before, and an answer that only says it did it goes back once', async () => {
        const [first, second, third] = ['again-1', 'again-2', 'again-3'].map(emailOf);
        fake.reply({ toolCalls: [{ id: 'i-4', name: 'organization_invite', arguments: { email: first } }] });
        const asked = (await chat('owner', { message: `Invite ${first}` })).body.data;
        fake.reply(`${first} has been invited.`);
        await decide('owner', asked.run.id, true);
        expect(await invitationsOf(first)).toHaveLength(1);

        // It copies its last answer: nothing was done, so it is told and does it now
        fake.reply(`${second} has been invited.`, { toolCalls: [{ id: 'i-5', name: 'organization_invite', arguments: { email: second } }] });
        const again = (await chat('owner', { message: `Now invite ${second} too`, conversation_id: asked.conversation_id })).body.data;
        expect(again.finish_reason).toBe('awaiting_approval');
        expect(again.run.pause.detail.arguments).toEqual({ email: second });
        const [seen, corrected] = fake.requests.slice(-2).map(sent => sent.messages);
        // The history has the call it made, not only the words
        expect(seen).toEqual(expect.arrayContaining([
            expect.objectContaining({ role: 'assistant', toolCalls: [expect.objectContaining({ name: 'organization_invite', arguments: { email: first } })] }),
            expect.objectContaining({ role: 'tool', toolName: 'organization_invite', content: expect.stringContaining('Done') }),
        ]));
        expect(corrected[corrected.length - 1].content).toContain('nothing was done');
        fake.reply('I did not invite them.');
        await decide('owner', again.run.id, false);

        // It says it twice without doing it: the answer says so, and the conversation keeps it
        fake.reply(`${third} has been invited.`, `I have invited ${third}.`);
        const said = (await chat('owner', { message: `And ${third}`, conversation_id: asked.conversation_id })).body.data;
        expect(said).toEqual(expect.objectContaining({ unconfirmed: true, tools: [], run: null }));
        const kept = await conversationOf('owner', asked.conversation_id);
        expect(kept.messages[kept.messages.length - 1]).toEqual(expect.objectContaining({ unconfirmed: true }));
        // The values of the calls never leave the server with the messages
        expect(kept.messages.flatMap((message: any) => message.tools).every((tool: any) => Object.keys(tool).join() === 'name,status')).toBe(true);
        expect(await invitationsOf(third)).toHaveLength(0);
    });

    it('live: each tool is an event, what comes before it is not the answer, and a change ends the stream waiting', async () => {
        fake.reply({ text: 'Let me look.', toolCalls: [{ id: 'm-3', name: 'organization_members', arguments: {} }] },
                   { toolCalls: [{ id: 'i-3', name: 'organization_invite', arguments: { email: emailOf('live') } }] });
        const res = await chat('owner', { message: 'Invite the new one', stream: true }).buffer(true)
            .parse((response, done) => { let text = ''; response.on('data', chunk => { text += chunk; }); response.on('end', () => done(null, text)); });
        const events = (res.body as string).split('\n\n').filter(block => block.startsWith('event: '))
            .map(block => ({ event: block.match(/^event: (.+)$/m)![1], data: JSON.parse(block.match(/^data: (.+)$/m)![1]) }));
        expect(events[0].event).toBe('start');
        expect(events.filter(item => item.event === 'tool').map(item => item.data)).toEqual([
            { name: 'organization_members', status: 'running' }, { name: 'organization_members', status: 'ok' },
            { name: 'organization_invite', status: 'running' }, { name: 'organization_invite', status: 'awaiting_approval' },
        ]);
        const last = events[events.length - 1];
        expect(last.event).toBe('done');
        expect(last.data).toEqual(expect.objectContaining({ finish_reason: 'awaiting_approval', conversation_id: events[0].data.conversation_id }));
        expect((await api().post(`/ai/runs/${last.data.run.id}/cancel`).set(as('owner'))).status).toBe(200);
    });

    it('the company decides how far: only reading offers no tool that changes something, off offers none', async () => {
        expect((await writeApp({ mode: 'on', level: 'read' })).status).toBe(200);
        expect(await appOf('member')).toEqual(expect.objectContaining({ mode: 'on', level: 'read', locked: true, value: true }));
        fake.reply('I can only read.');
        await chat('owner', { message: 'Invite someone' });
        expect(offered()).toContain('organization_members');
        expect(offered()).not.toContain('organization_invite');
        expect((await chat('owner', { message: 'Hi', app: false })).status).toBe(403);

        expect((await writeApp({ mode: 'off' })).status).toBe(200);
        const locked = await chat('owner', { message: 'Hi', app: true });
        expect(locked.status).toBe(403);
        expect(locked.body.data).toEqual(expect.objectContaining({ reason: 'knowledge_locked', kind: 'app' }));
        await chat('owner', { message: 'Hi' });
        expect(offered()).toEqual([]);

        const bad = await writeApp({ mode: 'choice', default: true, level: 'always' });
        expect(bad.status).toBe(400);
        expect((await writeApp({ mode: 'choice', default: true, level: 'approve' })).status).toBe(200);
    });

    it('a person gets only the tools of their role', async () => {
        fake.reply('Hello.');
        expect((await chat('member', { message: 'Invite someone to the team' })).status).toBe(200);
        expect(offered()).not.toContain('organization_invite');
    });

    it('a model that did not pass its exam only talks: the platform sees why and gives it again', async () => {
        const root = () => api().get('/ai/exams').set(as('root'));
        expect((await api().get('/ai/exams').set(as('owner'))).status).toBe(403);
        expect((await api().post('/ai/exams').set(as('owner')).send({ profile: 'default' })).status).toBe(403);
        expect((await root()).body.data.models[0]).toEqual(expect.objectContaining({ state: 'exempt', allowed: true }));

        // A model that is examined (its provider is another one; the fake one still answers)
        Object.assign(config.AI, { PROVIDER: 'ollama', MODEL: EXAMINED });
        Object.assign(config.AI.AGENTS.EXAM, { MODE: 'required', MIN_PERCENT: 80, RUNS: 1, AUTO: 'free' });
        resetAI();
        resetAgentModels();
        AIProviderFactory.useProvider(fake);
        expect(await appOf('owner')).toEqual(expect.objectContaining({ available: false, unavailable_reason: 'model_not_fit', locked: true, value: false }));
        fake.reply('Hello.');
        const plain = await chat('owner', { message: 'Who is in my team?' });
        expect(plain.status).toBe(200);
        expect(offered()).toEqual([]);
        const agents = (await api().get('/ai/agents').set(as('owner'))).body.data.agents;
        expect(Object.fromEntries(agents.map((agent: any) => [agent.name, agent.unavailable_reason]))).toEqual(
            expect.objectContaining({ 'app-task': 'model_not_fit', 'meeting-summary': null }));
        const refused = await api().post('/ai/runs').set(as('owner')).send({ agent: 'app-task', input: { task: 'Invite someone' } });
        expect(refused.status).toBe(409);
        expect(refused.body.data).toEqual(expect.objectContaining({ reason: 'model_not_fit' }));

        // Nobody examined it and it costs nothing: the server does it by itself, once
        expect(await examineNewModels()).toBe(1);
        expect(await examineNewModels()).toBe(0);
        expect((await root()).body.data.models[0]).toEqual(expect.objectContaining({
            state: 'examining', allowed: false, exam: null, progress: { status: 'queued', done: 0, total: examTasks().length },
        }));
        expect((await appOf('owner')).unavailable_reason).toBe('model_examining');
        // It answers the same to everything: it fails
        fake.setHandler(() => 'Done.');
        await worker.runUntilIdle();
        const failed = (await root()).body.data;
        expect(failed).toEqual(expect.objectContaining({ agents_profile: null, mode: 'required', min_percent: 80, runs: 1, auto: 'free', can_start: true }));
        expect(failed.models[0]).toEqual(expect.objectContaining({ model: EXAMINED, free: true, state: 'unfit', allowed: false, progress: null, error: null }));
        expect(failed.models[0].exam.percent).toBeLessThan(80);
        expect(failed.models[0].exam.failures[0]).toEqual(expect.objectContaining({ request: expect.any(String), expected: expect.any(String), did: expect.any(String) }));
        // The platform pays the exam: its calls have no person
        const usage = await (await Database.getInstance()).getRepository(AiUsage).find({ where: { purpose: 'agent:exam', created_date: MoreThanOrEqual(startedAt) } });
        expect(usage.length).toBeGreaterThan(0);
        expect(usage.every(row => row.user_id === null && Number(row.credits ?? 0) === 0)).toBe(true);

        // Given again by the platform, with its audit; a profile that is not of the agents is refused
        expect((await api().post('/ai/exams').set(as('root')).send({ profile: 'nobody' })).status).toBe(400);
        const again = await api().post('/ai/exams').set(as('root')).send({ profile: 'default' });
        expect(again.status).toBe(200);
        expect(again.body.data.progress).toEqual(expect.objectContaining({ status: 'queued' }));
        // While it waits the last result still counts
        expect(again.body.data.state).toBe('unfit');
        expect(await (await Database.getInstance()).getRepository(AuditLog).count({ where: { action: 'ai_model.exam_started', created_date: MoreThanOrEqual(startedAt) } })).toBe(1);
        await worker.runUntilIdle();

        // One that passes works in the app at once; a higher minimum takes it away without another exam
        const ds = await Database.getInstance();
        const now = new Date();
        await ds.getRepository(AiModelExam).save(Object.assign(new AiModelExam(), {
            provider: 'ollama', model: EXAMINED, version: EXAM_VERSION, status: 'done', percent: '90.5', passed: 19, done: 21, total: 21, safety_failures: 0,
            no_tools: false, created_date: now, updated_date: now, finished_date: now,
        }));
        resetAgentModels();
        expect(await appOf('owner')).toEqual(expect.objectContaining({ available: true, unavailable_reason: null, value: true }));
        config.AI.AGENTS.EXAM.MIN_PERCENT = 95;
        resetAgentModels();
        expect((await agentModelService().ofProfile()).state).toBe('unfit');
        // "warn" lets it work; the screen of the platform still says it did not pass
        config.AI.AGENTS.EXAM.MODE = 'warn';
        resetAgentModels();
        expect(await agentModelService().ofProfile()).toEqual(expect.objectContaining({ state: 'unfit', allowed: true }));
    });
});
