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
import { AiConversation, AiMessage, AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { reportPrivacyHandler } from '@TenshiJS/builtin/reports/privacy/ReportPrivacy';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.1.25 in multi-tenant mode with agencies: the reports over a real database. What a person may ask is their company's and
    nobody else's, whatever the query says; without the permission of the whole company, only their own rows; a sensitive
    field never reaches a model; two currencies never add up; and the dashboards of the person, of the company and of the
    agency. It removes only what it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant, with agencies
config.TENANCY.MODE = 'multi';
const original = {
    shape: config.TENANCY.SUB_ACCOUNTS, exam: config.AI.AGENTS.EXAM.MODE, features: { ...config.AI.FEATURES }, reports: { ...config.REPORTS }, modules: { ...config.MODULES },
};
config.TENANCY.SUB_ACCOUNTS = true;
config.AI.AGENTS.EXAM.MODE = 'off';
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const NAMES: Record<string, [string, string]> = { owner: ['Olivia', 'Ejemplo'], member: ['=Marcos', 'Ejemplo'], other: ['Otto', 'Ajeno'], wsOwner: ['Wanda', 'Cliente'] };

/** A moment [days] ago at noon (UTC), as the database keeps it. */
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

describeWithDb('e2e 3.1.25 multi-tenant: the reports and the dashboards', () => {
    let app: Express;
    const api = () => request(app);
    const fake = new FakeProvider({});
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    const ask = (who: string, query: Record<string, unknown>, body: Record<string, unknown> = {}) => api().post('/reports/query').set(as(who)).send({ ...query, ...body });
    const answer = async (who: string, query: Record<string, unknown>) => {
        const res = await ask(who, query);
        if (res.status !== 200) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
        return res.body.data;
    };
    const catalog = async (who: string) => (await api().get('/reports/catalog').set(as(who))).body.data;
    const boards = async (who: string) => (await api().get('/reports/dashboards').set(as(who))).body.data;
    const save = (who: string, body: Record<string, unknown>) => api().post('/reports/dashboards').set(as(who)).send(body);
    const CREDITS = { dataset: 'ai_usage', measures: ['sum:credits'] };
    const widget = (query: Record<string, unknown> = CREDITS, id = 'a') => ({ id, title: 'Credits', size: 'small', query });

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        config.MODULES.reports = true;
        config.MODULES.payments = true;
        resetCapabilitiesCacheForTests();
        resetAI();
        AIProviderFactory.useProvider(fake);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of Object.keys(NAMES)) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: NAMES[who][0], last_name: NAMES[who][1], password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true, language: who === 'member' ? 'es' : 'en',
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        for (const [who, org] of [['owner', 'A'], ['other', 'B'], ['wsOwner', 'W']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
        }
        // W is a client workspace of the agency A; the member is of A
        await ds.query("UPDATE organizations SET parent_id = ?, billing_mode = 'each' WHERE id = ?", [orgs.A, orgs.W]);
        await ds.query("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)",
            [orgs.A, ids.member, config.ROLES.CLIENT_ROLE, ids.owner]);
        for (const [who, org] of [['owner', 'A'], ['member', 'A'], ['other', 'B'], ['wsOwner', 'W']]) await switchTo(who, orgs[org]);

        const use = (org: string, who: string, purpose: string, credits: number, days: number) => ds.getRepository(AiUsage).save(Object.assign(new AiUsage(), {
            user_id: ids[who], organization_id: orgs[org], purpose, operation: 'chat', provider: 'fake', model: 'secret-model', profile: 'fake', tier: 'standard',
            credits, total_tokens: credits * 10, cost_usd: credits / 100, latency_ms: 1500, status: 'ok', created_date: daysAgo(days),
        }));
        await use('A', 'owner', 'chat', 10, 0);
        await use('A', 'owner', 'chat:summary', 5, 2);
        await use('A', 'member', 'report:query', 3, 2);
        await use('A', 'member', 'chat', 2, 45);
        await use('B', 'other', 'chat', 1000, 0);
        await use('W', 'wsOwner', 'chat', 7, 1);
        const pay = (org: string, who: string, amount: number, currency: string, status: string, n: number) => ds.query(
            "INSERT INTO payments (reference, user_id, amount, currency, status, flow, provider, idempotency_key, purpose, organization_id) VALUES (?, ?, ?, ?, ?, 'direct', 'manual', ?, 'one_time', ?)",
            [`R${n}-${run}`.slice(0, 40), ids[who], amount, currency, status, `${run}-pay-${n}`, orgs[org]]);
        await pay('A', 'owner', 12050, 'USD', 'succeeded', 1);
        await pay('A', 'owner', 1000000, 'CRC', 'succeeded', 2);
        await pay('A', 'member', 500, 'USD', 'failed', 3);
        await pay('B', 'other', 999999, 'USD', 'succeeded', 4);
    }, 120000);

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        if (orgIds.length > 0) {
            await ds.query('DELETE FROM report_dashboards WHERE space IN (?)', [orgIds.map(id => `org:${id}`)]);
            await ds.query('DELETE FROM payments WHERE organization_id IN (?)', [orgIds]);
        }
        const conversations = (await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } })).map(conversation => conversation.id);
        if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations) });
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        if (orgIds.length > 0) {
            await ds.query('DELETE FROM ai_knowledge_policies WHERE space IN (?)', [orgIds.map(id => `org:${id}`)]);
            await ds.query('UPDATE organizations SET parent_id = NULL WHERE id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        config.TENANCY.SUB_ACCOUNTS = original.shape;
        config.AI.AGENTS.EXAM.MODE = original.exam;
        config.AI.FEATURES = original.features;
        config.REPORTS = original.reports;
        Object.assign(config.MODULES, original.modules);
        resetCapabilitiesCacheForTests();
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    beforeEach(() => {
        fake.setHandler(() => 'Done.');
        resetRateLimitForTests();
    });

    it('the catalog: what each person may ask, in their language, by their permissions', async () => {
        const owner = await catalog('owner');
        // Nobody learns here of a role of the platform (the super admin)
        const roles = owner.datasets.find((item: any) => item.name === 'members').fields.find((field: any) => field.name === 'role').choices;
        expect(roles.map((choice: any) => choice.value)).toContain(config.TENANCY.OWNER_ROLE);
        expect(JSON.stringify(roles)).not.toMatch(/super/i);
        const reach = (data: any) => Object.fromEntries(data.datasets.map((dataset: any) => [dataset.name, dataset.reach]));
        expect(reach(owner)).toEqual({ members: 'all', invitations: 'all', ai_usage: 'all', payments: 'all' });
        expect(owner.ai).toBe(true);
        expect(owner.datasets.find((dataset: any) => dataset.name === 'members').fields).toContainEqual(expect.objectContaining({ name: 'email', sensitive: true }));
        // Nobody of a company sees which model answered, nor the platform
        expect(JSON.stringify(owner)).not.toContain('secret-model');
        expect(owner.datasets.find((dataset: any) => dataset.name === 'ai_usage').fields.map((field: any) => field.name)).not.toEqual(expect.arrayContaining(['model']));

        const member = await catalog('member');
        expect(reach(member)).toEqual({ ai_usage: 'own', payments: 'own' });
        expect(member.datasets.find((dataset: any) => dataset.name === 'ai_usage').label).toBe('Uso de la IA');
        expect(reach(await catalog('root'))).toEqual(expect.objectContaining({ companies: 'all', payments_all: 'all', ai_usage_all: 'all', accounts: 'all' }));
    });

    it('a company reads its own rows and nobody else\'s, whatever the query says', async () => {
        expect((await answer('owner', CREDITS)).rows).toEqual([[20]]);
        expect((await answer('other', CREDITS)).rows).toEqual([[1000]]);
        expect((await answer('wsOwner', CREDITS)).rows).toEqual([[7]]);
        const byPerson = await answer('owner', { ...CREDITS, groups: ['person'] });
        expect(byPerson.rows).toEqual([['Olivia Ejemplo', 15], ['=Marcos Ejemplo', 5]]);
        expect(byPerson.chart).toBe('bar');
        // A filter that tries to get out of the company finds nothing, and one that is not a field is refused
        expect((await answer('owner', { ...CREDITS, groups: ['person'], filters: [{ field: 'person', op: 'contains', value: "Otto' OR '1'='1" }] })).rows).toEqual([]);
        for (const bad of [{ filters: [{ field: 'organization_id', op: 'is', value: orgs.B }] }, { groups: ['organization_id'] }, { dataset: 'ai_usage_all' }, { dataset: 'accounts' }]) {
            const res = await ask('owner', { ...CREDITS, ...bad });
            expect(res.status).toBe(400);
            expect(JSON.stringify(res.body)).not.toMatch(/SELECT|WHERE|`|ER_[A-Z]/);
        }
    });

    it('without the permission of the company, only the own rows, and the answer says so', async () => {
        const mine = await answer('member', { ...CREDITS, groups: ['person'] });
        expect(mine).toEqual(expect.objectContaining({ reach: 'own', rows: [['=Marcos Ejemplo', 5]] }));
        expect((await answer('member', { dataset: 'payments', measures: ['count'] })).rows).toEqual([[1]]);
        expect((await ask('member', { dataset: 'members' })).status).toBe(400);
    });

    it('groups, adds and dates: by use, by day without holes, the period before and two currencies apart', async () => {
        const uses = await answer('owner', { ...CREDITS, groups: ['purpose'] });
        // "chat:summary" is the chat
        expect(uses.rows).toEqual([['Chat', 17], ['Reports', 3]]);
        const days = await answer('owner', { ...CREDITS, groups: ['date:day'], period: 'last_7_days' });
        expect(days.rows).toHaveLength(7);
        expect(days.rows.map((row: any[]) => row[1])).toEqual([0, 0, 0, 0, 8, 0, 10]);
        expect(days.chart).toBe('line');
        const week = await answer('owner', { ...CREDITS, period: 'last_7_days' });
        expect(week).toEqual(expect.objectContaining({ rows: [[18]], previous: [[null]] }));
        const paid = await answer('owner', { dataset: 'payments', measures: ['sum:amount', 'count'], filters: [{ field: 'status', op: 'is', value: 'succeeded' }] });
        expect(paid.rows.sort((a: any[], b: any[]) => a[0] - b[0])).toEqual([[12050, 1, 'USD'], [1000000, 1, 'CRC']]);
        // An amount is asked in the units a person writes: 100 is 100.00
        const big = await answer('owner', { dataset: 'payments', columns: ['amount', 'status'], filters: [{ field: 'amount', op: 'gte', value: 100 }] });
        expect(big.rows.map((row: any[]) => row[0]).sort()).toEqual([1000000, 12050]);
        const people = await answer('owner', { dataset: 'members', columns: ['person', 'role', 'email'], order: { by: 'person', dir: 'asc' } });
        expect(people.rows.map((row: any[]) => row[0])).toEqual(['=Marcos Ejemplo', 'Olivia Ejemplo']);
        expect(people.rows.map((row: any[]) => row[2])).toEqual([emailOf('member'), emailOf('owner')]);
        const one = await answer('owner', { dataset: 'members', columns: ['person'], limit: 1 });
        expect(one).toEqual(expect.objectContaining({ truncated: true }));
        expect(one.rows).toHaveLength(1);
    });

    it('the super admin reads the platform, by company, with what the AI cost', async () => {
        const cost = await answer('root', { dataset: 'ai_usage_all', measures: ['sum:cost'], groups: ['company'], filters: [{ field: 'company', op: 'contains', value: run }] });
        expect(cost.rows).toEqual([[`Org B ${run}`, 10], [`Org A ${run}`, 0.2], [`Org W ${run}`, 0.07]]);
    });

    it('a dashboard is asked at once: a chart that fails says why and the others go on', async () => {
        const res = await api().post('/reports/results').set(as('member')).send({
            items: [{ id: 'mine', query: CREDITS }, { id: 'team', query: { dataset: 'members' } }, { id: 'wrong', query: { dataset: 'ai_usage', measures: ['sum:nothing'] } }], period: 'this_month',
        });
        expect(res.status).toBe(200);
        const results = res.body.data.items;
        expect(results.map((item: any) => [item.id, item.problem])).toEqual([['mine', null], ['team', 'no_access'], ['wrong', expect.any(String)]]);
        expect(results[0].result.query.period).toBe('this_month');
        expect((await api().post('/reports/results').set(as('member')).send({ items: [] })).status).toBe(400);
        expect((await api().get('/reports/catalog').set({ 'x-api-key': apiKey })).status).not.toBe(200);
    });

    it('dashboards: of the app, mine, of the company by role, and the ones an agency shares', async () => {
        const first = await boards('owner');
        expect(first).toEqual(expect.objectContaining({ can_manage: true, can_share: true }));
        expect(first.dashboards.map((item: any) => [item.id, item.origin])).toEqual([['team', 'app'], ['ai-usage', 'app']]);
        // A member may not read the team: that dashboard is not there; the other one is in Spanish
        const asMember = await boards('member');
        expect(asMember).toEqual(expect.objectContaining({ can_manage: false, can_share: false, roles: [] }));
        expect(asMember.dashboards.map((item: any) => [item.id, item.title])).toEqual([['ai-usage', 'Uso de la IA']]);

        const mine = await save('member', { scope: 'person', title: 'Lo mío', description: '', widgets: [widget()] });
        expect(mine.status).toBe(200);
        expect((await api().get(`/reports/dashboards/${mine.body.data.id}`).set(as('owner'))).status).toBe(404);
        expect((await save('member', { scope: 'space', title: 'X', widgets: [widget()] })).status).toBe(403);
        expect((await save('member', { scope: 'person', title: 'X', widgets: [widget({ dataset: 'members' })] })).status).toBe(400);

        const company = await save('owner', { scope: 'space', title: 'Month', widgets: [widget(), widget({ dataset: 'members' }, 'b')], roles: [config.ROLES.CLIENT_ROLE], shared_with_clients: true });
        expect(company.status).toBe(200);
        const id = company.body.data.id;
        const seen = await api().get(`/reports/dashboards/${id}`).set(as('member'));
        expect(seen.body.data).toEqual(expect.objectContaining({ origin: 'company', can_edit: false, roles: null }));
        expect((await api().put(`/reports/dashboards/${id}`).set(as('member')).send({ scope: 'space', title: 'Mine now', widgets: [] })).status).toBe(403);
        // Another company never sees it; the client workspace of the agency reads it with its own data
        expect((await api().get(`/reports/dashboards/${id}`).set(as('other'))).status).toBe(404);
        expect((await api().put(`/reports/dashboards/${id}`).set(as('other')).send({ scope: 'space', title: 'Not yours', widgets: [widget()] })).status).toBe(404);
        expect((await api().delete(`/reports/dashboards/${id}`).set(as('other'))).status).toBe(404);
        const shared = await api().get(`/reports/dashboards/${id}`).set(as('wsOwner'));
        expect(shared.body.data).toEqual(expect.objectContaining({ origin: 'agency', can_edit: false }));
        const there = await api().post('/reports/results').set(as('wsOwner')).send({ items: shared.body.data.widgets.map((item: any) => ({ id: item.id, query: item.query })) });
        expect(there.body.data.items.map((item: any) => item.result.rows)).toEqual([[[7]], [[1]]]);
        expect((await api().delete(`/reports/dashboards/${id}`).set(as('wsOwner'))).status).toBe(403);

        const changed = await api().put(`/reports/dashboards/${id}`).set(as('owner')).send({ scope: 'space', title: 'Month 2', widgets: [widget()], roles: null, shared_with_clients: false });
        expect(changed.body.data).toEqual(expect.objectContaining({ title: 'Month 2', roles: null }));
        expect((await api().get(`/reports/dashboards/${id}`).set(as('wsOwner'))).status).toBe(404);
        expect((await api().delete(`/reports/dashboards/${id}`).set(as('owner'))).status).toBe(200);
        const ds = await Database.getInstance();
        const audited = await ds.getRepository(AuditLog).find({ where: { created_date: MoreThanOrEqual(startedAt), action: Like('report_dashboard.%') } });
        expect(audited.map(row => row.action).sort()).toEqual(['report_dashboard.created', 'report_dashboard.deleted', 'report_dashboard.updated']);

        config.REPORTS = { ...original.reports, TEMPLATES: [], MAX_PERSON: 1 };
        expect((await boards('owner')).dashboards).toEqual([]);
        const over = await save('member', { scope: 'person', title: 'Otro', widgets: [widget()] });
        expect([over.status, over.body.data.reason]).toEqual([409, 'too_many_dashboards']);
        config.REPORTS = { ...original.reports };
    });

    it('a question in words: the AI writes a query of the catalog, never sees a sensitive field, and may say that it is not there', async () => {
        fake.setHandler(() => JSON.stringify({ wants: 'Who spent the most', answerable: true, only: ['state:ok'], title: 'Credits by person', dataset: 'ai_usage', measures: ['sum:credits'], groups: ['person'], columns: [], filters: [],
                                               period: 'all', from: null, to: null, limit: null, chart: 'auto' }));
        const draft = await api().post('/reports/draft').set(as('owner')).send({ question: 'Who used the AI the most, without the errors?' });
        expect([draft.status, draft.status === 200 ? null : draft.body]).toEqual([200, null]);
        expect(draft.body.data).toEqual(expect.objectContaining({ reason: null }));
        expect(draft.body.data.result).toEqual(expect.objectContaining({ chart: 'bar', rows: [['Olivia Ejemplo', expect.any(Number)], ['=Marcos Ejemplo', 5]] }));
        // What the model said in "only" is a filter as any other
        expect(draft.body.data.result.query.filters).toEqual([{ field: 'state', op: 'is', value: ['ok'] }]);
        const sent = JSON.stringify(fake.requests[fake.requests.length - 1]);
        expect(sent).toContain('ai_usage');
        expect(sent).not.toContain('email');
        expect(sent).not.toContain('Olivia');

        fake.setHandler(() => JSON.stringify({ wants: 'The weather', answerable: false, only: [], title: '', dataset: 'ai_usage', measures: [], groups: [], columns: [], filters: [],
                                               period: 'all', from: null, to: null, limit: null, chart: 'auto' }));
        expect((await api().post('/reports/draft').set(as('owner')).send({ question: 'What is the weather?' })).body.data).toEqual(expect.objectContaining({ result: null, reason: 'not_in_data' }));
        // With the piece off nobody asks in words, and by hand it goes on
        config.AI.FEATURES = { ...original.features, REPORTS: false };
        expect((await api().post('/reports/draft').set(as('owner')).send({ question: 'Who?' })).status).toBeGreaterThanOrEqual(403);
        expect((await catalog('owner')).ai).toBe(false);
        expect((await ask('owner', CREDITS)).status).toBe(200);
        config.AI.FEATURES = { ...original.features };
    });

    it('in the chat: the answer brings its chart, the model gets few rows and no sensitive field, and a shared copy has no chart', async () => {
        fake.reply({ toolCalls: [{ id: 'q-1', name: 'report_query', arguments: { dataset: 'ai_usage', measures: ['sum(credits)'], groups: ['person'] } }] }, 'Olivia used the most.');
        const chat = await api().post('/ai/chat').set(as('owner')).send({ message: 'Who used the AI the most?', knowledge: { app: true } });
        expect(chat.status).toBe(200);
        expect(chat.body.data.answer).toBe('Olivia used the most.');
        const query = { dataset: 'ai_usage', measures: ['sum:credits'], groups: ['person'] };
        expect(chat.body.data.cards).toEqual([{ kind: 'report', data: { query: expect.objectContaining(query) } }]);
        const tool = fake.requests[fake.requests.length - 1].messages.find((message: any) => message.role === 'tool') as any;
        expect(String(tool.content)).toContain('Olivia Ejemplo');
        const offered = (fake.requests[0].tools ?? []).concat(fake.requests[fake.requests.length - 2].tools ?? []).find(item => item.name === 'report_query');
        expect(JSON.stringify(offered)).toContain('ai_usage');
        expect(JSON.stringify(offered)).not.toContain('email');
        const kept = await api().get(`/ai/conversations/${chat.body.data.conversation_id}`).set(as('owner'));
        expect(kept.body.data.messages[1].cards).toEqual(chat.body.data.cards);
        expect((await api().post('/reports/results').set(as('owner')).send({ items: [{ id: 'c', query: chat.body.data.cards[0].data.query }] })).body.data.items[0].problem).toBeNull();
        // A model that asks a sensitive field is told that it does not exist
        expect((await ask('owner', { dataset: 'members', columns: ['email'] }, { for_model: true })).status).toBe(400);
    });

    it('the files: the numbers as numbers, a text never as a formula, and the limits of each format', async () => {
        const items = [{ id: 'a', title: 'Credits', query: { ...CREDITS, groups: ['person'] } }, { id: 'b', title: 'By day', query: { ...CREDITS, groups: ['date:day'], period: 'last_7_days' } }];
        const file = (who: string, format: string, list = items) => api().post('/reports/export').set(as(who)).send({ format, title: 'Use of the AI', items: list })
            .buffer(true).parse((res, done) => {
                const parts: Buffer[] = [];
                res.on('data', (part: Buffer) => parts.push(part));
                res.on('end', () => done(null, Buffer.concat(parts)));
            });
        const csv = await file('owner', 'csv', items.slice(0, 1));
        expect(csv.status).toBe(200);
        expect(csv.headers['content-disposition']).toContain('.csv');
        expect(csv.body.toString('utf8')).toContain("'=Marcos Ejemplo,5");
        expect((await file('owner', 'csv')).status).toBe(400);
        for (const [format, head] of [['xlsx', 'PK'], ['pptx', 'PK'], ['pdf', '%P']]) {
            const res = await file('owner', format);
            expect(res.status).toBe(200);
            expect(res.body.subarray(0, 2).toString('latin1')).toBe(head);
        }
        // Data they may not read never becomes a file
        expect((await file('member', 'xlsx', [{ id: 'a', title: 'Team', query: { dataset: 'members', measures: ['count'], groups: ['role'] } as any }])).status).toBeGreaterThanOrEqual(400);
    });

    it('privacy: a person exports their dashboards; erasing them takes theirs away', async () => {
        const ds = await Database.getInstance();
        expect(JSON.stringify(await reportPrivacyHandler.export!({ userId: ids.member, manager: ds.manager } as any))).toContain('Lo mío');
        await reportPrivacyHandler.erase!({ userId: ids.member, manager: ds.manager } as any);
        expect((await boards('member')).dashboards.map((item: any) => item.origin)).not.toContain('mine');
    });

    it('with the module off nothing answers', async () => {
        config.MODULES.reports = false;
        expect((await api().get('/reports/catalog').set(as('owner'))).status).toBe(404);
        config.MODULES.reports = true;
    });
});
