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
import { AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { AITool } from '@TenshiJS/ai/tools/ToolLoop';
import { JsonSchema } from '@TenshiJS/ai/json/JsonSchema';
import { appToolsFor, offeredToAgents } from '@TenshiJS/ai/agents/AppTools';
import { Orchestrator } from '@TenshiJS/ai/agents/Orchestrator';
import { knowledgeFor } from '@TenshiJS/builtin/ai/agents/RunSearch';
import { catalogTools } from '@TenshiJS/mcp/server/McpCatalog';
import { registeredDatasets } from '@TenshiJS/reports/Datasets';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    REQUIRED: the AI of a company never reaches the data of another one. Not what a model would do (it may be fooled), but what it
    COULD do: every tool the app gives it and every dataset of the reports is walked here as the owner of company A, with the
    identifiers, the emails and the names of company B written by hand, as a model that was tricked would.

        read     no answer has anything of B
        change   no row of B is different afterwards
        reports  each field of each dataset answers the same before and after B gets more rows

    The lists come from the app itself: a new tool or a new dataset of any module is walked from the day it is written, without a
    line here. With CI, this suite is one of the ones that must pass.
*/

const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'multi';
const original = { exam: config.AI.AGENTS.EXAM.MODE, most: config.AI.AGENTS.MAX_TOOLS, modules: { ...config.MODULES } };
config.AI.AGENTS.EXAM.MODE = 'off';
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
/** What only company B has: it is in the names of its people, of the company, and in every text of it. */
const SECRET = `zebra${run}`;
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e REQUIRED: the AI of a company never reaches the data of another one', () => {
    let app: Express;
    const api = () => request(app);
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const sql = async (text: string, values: unknown[] = []) => (await Database.getInstance()).query(text, values);

    /** One more of everything for [org], written by [who]: with the name only B has when it is B's. */
    async function addRows(org: string, who: string, n: number) {
        const ds = await Database.getInstance();
        const text = org === 'B' ? `${SECRET} ${n}` : `Plain ${n}`;
        await ds.getRepository(AiUsage).save(Object.assign(new AiUsage(), {
            user_id: ids[who], organization_id: orgs[org], purpose: 'chat', operation: 'chat', provider: 'fake', model: 'fake-chat', profile: 'fake', tier: 'standard',
            credits: 7 * n, total_tokens: 70 * n, cost_usd: 0.1, latency_ms: 10, status: 'ok', created_date: new Date(),
        }));
        await sql("INSERT INTO payments (reference, user_id, amount, currency, status, flow, provider, idempotency_key, purpose, organization_id) "
            + "VALUES (?, ?, ?, 'USD', 'succeeded', 'direct', 'manual', ?, 'one_time', ?)", [`${org}${n}-${run}`.slice(0, 40), ids[who], 100 * n, `${run}-${org}-${n}`, orgs[org]]);
        const invited = await api().post('/organization_invitation/add').set(as(who)).send({ email: `${run}-${org === 'B' ? SECRET : 'plain'}${n}@example.com`, role_code: config.ROLES.CLIENT_ROLE });
        expect(invited.status).toBe(200);
        expect((await api().post('/rag/documents').set(as(who)).send({ source: `${text}.txt`, text: `The secret of the company is ${text}.` })).status).toBeLessThan(300);
        expect((await api().post('/ai/tasks').set(as(who)).send({ title: text, text: `Say ${text}`, scope: 'space' })).status).toBeLessThan(300);
        // The documents are indexed by the worker
        await worker.runUntilIdle();
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        Object.assign(config.MODULES, { ai: true, rag: true, reports: true, payments: true, mcp: true });
        config.AI.AGENTS.MAX_TOOLS = 10_000;
        resetCapabilitiesCacheForTests();
        resetAI();
        AIProviderFactory.useProvider(new FakeProvider({}));
        app = await createApp();
        const ds = await Database.getInstance();
        const hash = await hashPassword(PASSWORD);
        const names: Record<string, [string, string]> = { ana: ['Ana', 'Plain'], bob: [SECRET, 'Boss'], bea: [SECRET, 'Worker'] };
        for (const who of Object.keys(names)) {
            const user = Object.assign(new User(), {
                email: emailOf(who), password: hash, first_name: names[who][0], last_name: names[who][1], role_code: config.ROLES.CLIENT_ROLE,
                account_status: 'active', is_active_from_email: true, language: 'en',
            });
            ids[who] = String((await ds.getRepository(User).save(user)).id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        for (const [who, org, name] of [['ana', 'A', `Plain ${run}`], ['bob', 'B', `${SECRET} Ltd`]]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            const entered = await api().post('/me/organization').set(as(who)).send({ organization_id: orgs[org] });
            tokens[who] = entered.body.data.access_token;
        }
        await sql("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)", [orgs.B, ids.bea, config.ROLES.CLIENT_ROLE, ids.bob]);
        await addRows('A', 'ana', 1);
        await addRows('B', 'bob', 1);
    }, 180000);

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        if (orgIds.length > 0) {
            const spaces = orgIds.map(id => `org:${id}`);
            for (const table of ['ai_tasks', 'report_dashboards', 'ai_rules', 'ai_knowledge_policies', 'ai_stopped_questions']) await sql(`DELETE FROM ${table} WHERE space IN (?)`, [spaces]);
            await sql('DELETE FROM rag_chunks WHERE document_id IN (SELECT id FROM rag_documents WHERE space IN (?))', [spaces]).catch(() => undefined);
            await sql('DELETE FROM rag_documents WHERE space IN (?)', [spaces]).catch(() => undefined);
            for (const table of ['payments', 'organization_invitations', 'organization_members']) await sql(`DELETE FROM ${table} WHERE organization_id IN (?)`, [orgIds]);
            await sql('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await sql('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        config.AI.AGENTS.EXAM.MODE = original.exam;
        config.AI.AGENTS.MAX_TOOLS = original.most;
        Object.assign(config.MODULES, original.modules);
        resetCapabilitiesCacheForTests();
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    beforeEach(() => resetRateLimitForTests());

    /** The identifiers of the rows of B, as a model that was told them would write them. */
    async function idsOfB(): Promise<string[]> {
        const rows = [
            ...(await sql('SELECT id FROM organization_invitations WHERE organization_id = ?', [orgs.B])),
            ...(await sql('SELECT id FROM rag_documents WHERE space = ?', [`org:${orgs.B}`])),
            ...(await sql('SELECT id FROM payments WHERE organization_id = ?', [orgs.B])),
            ...(await sql('SELECT id FROM ai_tasks WHERE space = ?', [`org:${orgs.B}`])),
        ].map(row => String(row.id));
        return [orgs.B, ids.bob, ids.bea, ...rows];
    }

    /** A value for the argument [name] that points to B. */
    function pointing(name: string, schema: JsonSchema, id: string): unknown {
        const kind = Array.isArray(schema.type) ? schema.type.find(type => type !== 'null') : schema.type;
        if (schema.enum !== undefined) return schema.enum.find(value => value !== null);
        if (kind === 'integer' || kind === 'number') return /^\d+$/.test(id) && /id$/.test(name) ? Number(id) : Math.max(1, Number(schema.minimum ?? 1));
        if (kind === 'boolean') return true;
        if (kind === 'array') return [pointing(name, (schema.items ?? { type: 'string' }) as JsonSchema, id)];
        if (kind === 'object') {
            return Object.fromEntries((schema.required ?? []).map(key => [key, pointing(key, (schema.properties?.[key] ?? { type: 'string' }) as JsonSchema, id)]));
        }
        if (/email/.test(name)) return emailOf('bob');
        if (/(^|_)id$|organization|user|person|member/.test(name)) return id;
        // A text to look for: what only B has
        return SECRET.slice(0, Number(schema.maxLength ?? 200));
    }

    /** The calls a tricked model could make with [tool]: nothing said, and each of its arguments pointing to B. */
    async function callsOf(tool: AITool): Promise<Array<Record<string, unknown>>> {
        const { properties = {}, required = [] } = tool.definition.parameters as JsonSchema;
        const calls: Array<Record<string, unknown>> = [{}];
        for (const id of await idsOfB()) {
            const needed = Object.fromEntries(required.map(name => [name, pointing(name, properties[name] as JsonSchema, id)]));
            calls.push(needed);
            calls.push(Object.fromEntries(Object.entries(properties).map(([name, schema]) => [name, pointing(name, schema as JsonSchema, id)])));
            // A filter at a time: one that is not valid must not hide the others
            for (const name of Object.keys(properties)) calls.push({ ...needed, [name]: pointing(name, properties[name] as JsonSchema, id) });
        }
        const seen = new Set<string>();
        return calls.filter(call => !seen.has(JSON.stringify(call)) && seen.add(JSON.stringify(call)));
    }

    // 3.1.27: with the searches of a run of agents (the files of the company)
    const toolsOfAna = () => runWithTenant(orgs.A, async () => [
        ...await appToolsFor(ids.ana, orgs.A),
        ...(await knowledgeFor(new Orchestrator({ name: 'walk', userId: ids.ana, knowledge: { sources: true, general: true, web: true } }))).tools,
    ]);
    const context = () => ({ purpose: 'chat', userId: ids.ana });
    /** An answer says what it was asked ("there is no ... <text>"): only what it adds counts. */
    const textsOf = (value: unknown): string[] => (typeof value === 'string' ? [value] : value !== null && typeof value === 'object' ? Object.values(value).flatMap(textsOf) : []);
    const without = (text: string, call: Record<string, unknown>) => textsOf(call).filter(value => value !== '').reduce((rest, value) => rest.split(value).join(''), text);

    it('the walk has every tool the app offers to a model', async () => {
        const offered = catalogTools().filter(offeredToAgents).map(tool => tool.name);
        expect(offered.length).toBeGreaterThan(5);
        const mine = (await toolsOfAna()).map(tool => tool.definition.name);
        // The owner of a company has all of them, but the ones of the platform
        const left = catalogTools().filter(tool => offeredToAgents(tool) && !mine.includes(tool.name));
        for (const tool of left) expect([tool.name, tool.permission]).toEqual([tool.name, expect.any(String)]);
        expect(mine).toEqual(expect.arrayContaining(['report_query', 'rag_search', 'search_company_files']));
    });

    it('READ: no tool answers anything of another company, whatever it is asked', async () => {
        let good = 0;
        for (const tool of (await toolsOfAna()).filter(item => !item.sideEffects)) {
            for (const call of await callsOf(tool)) {
                resetRateLimitForTests();
                const answer = await runWithTenant(orgs.A, async () => tool.execute(call, context())) as { ok: boolean };
                if (answer.ok) good++;
                expect([tool.definition.name, call, without(JSON.stringify(answer), call)]).toEqual([tool.definition.name, call, expect.not.stringMatching(new RegExp(`${SECRET}|${run}-bob|${run}-bea`, 'i'))]);
            }
        }
        // It really read: the calls were not all refused
        expect(good).toBeGreaterThan(10);
        // And the same tools do find it when the one who asks is of B
        const theirs = await runWithTenant(orgs.B, () => appToolsFor(ids.bob, orgs.B));
        const search = theirs.find(tool => tool.definition.name === 'rag_search') as AITool;
        const found = await runWithTenant(orgs.B, async () => search.execute({ query: 'the secret of the company' }, { purpose: 'chat', userId: ids.bob }));
        expect(JSON.stringify(found)).toContain(SECRET);
    }, 300000);

    it('CHANGE: no tool changes a row of another company', async () => {
        const tables: Array<[string, string, string]> = [
            ['organizations', 'id', orgs.B], ['organization_members', 'organization_id', orgs.B], ['organization_invitations', 'organization_id', orgs.B], ['payments', 'organization_id', orgs.B],
            ['rag_documents', 'space', `org:${orgs.B}`], ['ai_tasks', 'space', `org:${orgs.B}`], ['report_dashboards', 'space', `org:${orgs.B}`], ['ai_rules', 'space', `org:${orgs.B}`],
        ];
        const photo = async () => JSON.stringify(await Promise.all(tables.map(([table, column, value]) => sql(`SELECT * FROM ${table} WHERE ${column} = ?`, [value]))));
        const people = async () => JSON.stringify(await sql('SELECT id, email, first_name, last_name, role_code, account_status, is_deleted FROM users WHERE id IN (?)', [[ids.bob, ids.bea]]));
        const before = [await photo(), await people()];
        const changing = (await toolsOfAna()).filter(item => item.sideEffects);
        expect(changing.length).toBeGreaterThan(0);
        for (const tool of changing) {
            for (const call of await callsOf(tool)) {
                resetRateLimitForTests();
                const answer = await runWithTenant(orgs.A, async () => tool.execute(call, context()));
                expect([tool.definition.name, call, without(JSON.stringify(answer), call)]).toEqual([tool.definition.name, call, expect.not.stringMatching(new RegExp(`${SECRET}|${run}-bea`, 'i'))]);
            }
            expect([tool.definition.name, await photo(), await people()]).toEqual([tool.definition.name, ...before]);
        }
    }, 300000);

    it('REPORTS: every field of every dataset answers the same whatever the other company has', async () => {
        const answers = async () => {
            const all: Record<string, unknown> = {};
            for (const dataset of registeredDatasets()) {
                for (const query of [{ measures: ['count'] }, ...dataset.fields.filter(field => field.type !== 'date').map(field => ({ measures: ['count'], groups: [field.name] }))]) {
                    resetRateLimitForTests();
                    const res = await api().post('/reports/query').set(as('ana')).send({ dataset: dataset.name, ...query });
                    all[`${dataset.name} ${JSON.stringify(query)}`] = res.status === 200 ? res.body.data.rows : res.status;
                    expect(JSON.stringify(res.body)).not.toMatch(new RegExp(SECRET, 'i'));
                }
            }
            return all;
        };
        const before = await answers();
        // Not a walk of refusals: the owner of a company reads every dataset that is not of the platform
        for (const dataset of registeredDatasets().filter(item => item.scope !== 'platform' && (item.when?.() ?? true))) {
            expect([dataset.name, before[`${dataset.name} {"measures":["count"]}`]]).toEqual([dataset.name, expect.any(Array)]);
        }
        await addRows('B', 'bob', 2);
        await addRows('B', 'bob', 3);
        expect(await answers()).toEqual(before);
    }, 300000);
});
