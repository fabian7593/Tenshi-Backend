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
import { useWebSearchProvider } from '@TenshiJS/ai/web/WebSearch';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.1.27, multi-tenant with credits: what an agent may look in (sources, general, web), as in the chat. Each kind is a tool it gets
    or not; the files are only the ones of the company of the run; each search of the web is charged, counts for the cap of the run
    and is free when it finds nothing; a lock of the company wins, also one put after the run was asked. It only removes its rows.
*/

const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'multi';
config.MODULES.credits = true;
config.MODULES.rag = true;
const originalWeb = { ...config.AI.WEB };
config.AI.WEB.PROVIDER = 'wikipedia';
const run = newRunId();
const MODEL = `fake-${run}`;
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const FILES = 'search_company_files';
const WEB = 'search_web';

describeWithDb('e2e 3.1.27: what an agent may look in (the files of the company, the web, what the model knows)', () => {
    let app: Express;
    const api = () => request(app);
    const fake = new FakeProvider({ model: MODEL });
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    const searched: string[] = [];
    let pages = [{ title: 'Flour prices', url: 'https://example.com/flour', snippet: 'A sack costs 20 dollars.' }];

    const start = (body: Record<string, unknown>, who = 'A') => api().post('/ai/runs').set(as(who)).send({ agent: 'app-task', max_credits: 100000, ...body });
    async function startAndWork(body: Record<string, unknown>) {
        const started = await start(body);
        expect(started.status).toBe(200);
        await worker.runUntilIdle();
        return (await api().get(`/ai/runs/${started.body.data.id}`).set(as('A'))).body.data;
    }
    const offered = () => (fake.requests[fake.requests.length - 1].tools ?? []).map((tool: any) => tool.name);
    const lastRequest = () => fake.requests[fake.requests.length - 1];
    const policy = (body: Record<string, unknown>) => api().put('/ai/knowledge').set(as('A')).send({
        sources: { mode: 'choice', default: true }, general: { mode: 'choice', default: true }, web: { mode: 'choice', default: false },
        app: { mode: 'choice', default: true, level: 'approve' }, ...body,
    });
    const searchCharges = async () => Number((await (await Database.getInstance()).query(
        "SELECT COUNT(*) AS n FROM credit_ledger l JOIN credit_wallets w ON w.id = l.wallet_id WHERE w.owner_id = ? AND l.reference LIKE 'action:ai.web_search%'", [orgs.A]))[0].n);

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        resetAI();
        AIProviderFactory.useProvider(fake);
        useWebSearchProvider({ name: 'test', search: async (query: string) => { searched.push(query); return pages; } });
        app = await createApp();
        const ds = await Database.getInstance();
        await ds.query('INSERT INTO ai_credit_rates (provider, model, input_per_million, output_per_million) VALUES (?, ?, ?, ?)', ['fake', MODEL, 1_000, 1_000]);
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        for (const who of ['A', 'B']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
            orgs[who] = (await api().post('/organization/add').set(as(who)).send({ name: `Org ${who} ${run}` })).body.data.id;
            tokens[who] = (await api().post('/me/organization').set(as(who)).send({ organization_id: orgs[who] })).body.data.access_token;
            expect((await api().post(`/credits/wallets/organization/${orgs[who]}/adjust`).set(as('root')).set('Idempotency-Key', `${run}-${who}`)
                .send({ amount: 100000, reason: 'test credits' })).status).toBe(200);
            expect((await api().post('/rag/documents').set(as(who)).send({ source: `returns-${who}.txt`, text: `The returns of the company ${who} take ${who === 'A' ? 'fifteen' : 'ninety'} days.` })).status).toBeLessThan(300);
        }
    });

    afterAll(async () => {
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
        useWebSearchProvider(null);
        Object.assign(config.AI.WEB, originalWeb);
        if (orgIds.length > 0) {
            const spaces = orgIds.map(id => `org:${id}`);
            await ds.query('DELETE FROM ai_knowledge_policies WHERE space IN (?)', [spaces]);
            await ds.query('DELETE c FROM rag_chunks c JOIN rag_documents d ON d.id = c.document_id WHERE d.space IN (?)', [spaces]);
            await ds.query('DELETE FROM rag_documents WHERE space IN (?)', [spaces]);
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

    it('the catalog says what each agent may be let look in, and the run keeps what was chosen', async () => {
        const { agents } = (await api().get('/ai/agents').set(as('A'))).body.data;
        const kinds = Object.fromEntries(agents.map((agent: any) => [agent.name, agent.knowledge]));
        expect(kinds['app-task']).toEqual(['sources', 'general', 'web']);
        expect(kinds['meeting-summary']).toEqual([]);

        // Nothing sent: the defaults of the company (the web is off)
        fake.reply('Done.');
        const first = await startAndWork({ input: { task: 'Say hello' } });
        expect(first.knowledge).toEqual(['sources', 'general']);
        expect(offered()).toContain(FILES);
        expect(offered()).not.toContain(WEB);
        // The files are never read by another way than this choice
        expect(offered().filter((name: string) => name.startsWith('rag_'))).toEqual([]);
        // An agent without a choice has none, whatever is sent
        fake.reply('A summary.');
        expect((await startAndWork({ agent: 'meeting-summary', input: { notes: 'Ana sends the quote.' }, web: true })).knowledge).toBeNull();
    });

    it('it reads the files of its company and never the ones of another one', async () => {
        fake.reply({ toolCalls: [{ id: 'f-1', name: FILES, arguments: { query: 'returns of the company' } }] }, 'Fifteen days (returns-A.txt).');
        const done = await startAndWork({ input: { task: 'How long do the returns take?' } });
        expect(done.status).toBe('completed');
        const messages = JSON.stringify(lastRequest().messages);
        expect(messages).toContain('fifteen');
        expect(messages).toContain('returns-A.txt');
        expect(messages).not.toContain('ninety');
        expect(messages).not.toContain('returns-B.txt');
        // The answer in the conversation says what it used
        const conversation = (await api().get(`/ai/conversations/${done.conversation_id}`).set(as('A'))).body.data;
        expect(conversation.messages[conversation.messages.length - 1].knowledge).toEqual(['sources']);
    });

    it('only the model: neither the files nor the web, and without what it knows it says so', async () => {
        fake.reply('Hello.');
        await startAndWork({ input: { task: 'Only the model' }, sources: false, web: false, general: true });
        expect(offered()).not.toContain(FILES);
        expect(offered()).not.toContain(WEB);
        expect(lastRequest().system).toContain('you may use what you know');
        fake.reply('I do not have that information.');
        const strict = await startAndWork({ input: { task: 'Only the files' }, sources: true, general: false });
        expect(strict.knowledge).toEqual(['sources']);
        expect(lastRequest().system).toContain('Answer only with what the tools give you');
    });

    it('each search of the web is charged once, adds to the run and stops at its cap; one that finds nothing is free', async () => {
        const before = await searchCharges();
        fake.reply({ toolCalls: [{ id: 'w-1', name: WEB, arguments: { query: 'price of flour' } }] }, 'A sack costs 20 dollars: https://example.com/flour');
        const done = await startAndWork({ input: { task: 'What does flour cost?' }, web: true });
        expect(done.knowledge).toEqual(['sources', 'general', 'web']);
        expect(searched).toEqual(['price of flour']);
        expect(JSON.stringify(lastRequest().messages)).toContain('https://example.com/flour');
        expect(await searchCharges()).toBe(before + 1);
        const { web_credits: price } = (await api().get('/ai/knowledge').set(as('A'))).body.data;
        expect(price).toBeGreaterThan(0);
        const usage = await (await Database.getInstance()).query('SELECT COALESCE(SUM(credits), 0) AS n FROM ai_usage WHERE run_id = ?', [done.id]);
        expect(done.credits).toBe(Number(usage[0].n) + price);

        pages = [];
        fake.reply({ toolCalls: [{ id: 'w-2', name: WEB, arguments: { query: 'nothing at all' } }] }, 'I found nothing.');
        await startAndWork({ input: { task: 'Look for nothing' }, web: true });
        expect(await searchCharges()).toBe(before + 1);
        pages = [{ title: 'Flour prices', url: 'https://example.com/flour', snippet: 'A sack costs 20 dollars.' }];
    });

    it('a lock of the company wins: 403 when it is asked, and off if it came after the run was asked', async () => {
        expect((await policy({ web: { mode: 'off' } })).status).toBe(200);
        const refused = await start({ input: { task: 'Look in the web' }, web: true });
        expect(refused.status).toBe(403);
        expect(refused.body.data).toEqual(expect.objectContaining({ reason: 'knowledge_locked', kind: 'web' }));
        expect((await policy({})).status).toBe(200);

        fake.reply('Without the web.');
        const queued = await start({ input: { task: 'Look in the web later' }, web: true });
        expect(queued.status).toBe(200);
        expect((await policy({ web: { mode: 'off' } })).status).toBe(200);
        await worker.runUntilIdle();
        expect(offered()).not.toContain(WEB);
        expect((await policy({})).status).toBe(200);
    });

    it('the same task with another choice is another work, not the same one sent twice', async () => {
        fake.reply('One.', 'Two.');
        const body = { input: { task: 'The same words' } };
        expect((await start({ ...body, web: false })).status).toBe(200);
        expect((await start({ ...body, web: false })).status).toBe(409);
        expect((await start({ ...body, web: true })).status).toBe(200);
        await worker.runUntilIdle();
    });
});
