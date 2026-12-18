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
import { AIChatRequest } from '@TenshiJS/ai/AITypes';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { useWebSearchProvider, WebSearchError } from '@TenshiJS/ai/web/WebSearch';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.1.19 in multi-tenant mode: what the AI may use (d25). A company that never chose follows AI.KNOWLEDGE.DEFAULTS;
    who has ai.knowledge locks a kind off or on, or leaves it to each person. The chat refuses a value against a lock,
    searches the web only while the platform has a provider (here the fake one), numbers its results after the files and
    links to them. It removes only what it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant
config.TENANCY.MODE = 'multi';
const originalWeb = { ...config.AI.WEB };
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e 3.1.19 multi-tenant: what the AI may use (the sources, the general knowledge, the web)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    // What the model received in its last call, and what it answers
    let last: AIChatRequest | null = null;
    let reply = 'Two days.';

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    const view = async (who: string) => {
        const res = await api().get('/ai/knowledge').set(as(who));
        expect(res.status).toBe(200);
        return res.body.data;
    };
    // The app (3.1.23) is off here: it has its own test (AIChatApp)
    const write = (who: string, body: Record<string, unknown>) => api().put('/ai/knowledge').set(as(who)).send({ app: { mode: 'off' }, ...body });
    const chat = (who: string, body: Record<string, unknown>) => api().post('/ai/chat').set(as(who)).send({ message: 'How long do the croissants last?', ...body });
    const lastUserMessage = () => String(last?.messages[last.messages.length - 1]?.content ?? '');

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        resetCapabilitiesCacheForTests();
        resetAI();
        AIProviderFactory.useProvider(new FakeProvider({ handler: (req: AIChatRequest) => { last = req; return reply; } }));
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['owner', 'member', 'bOwner']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        for (const [who, org] of [['owner', 'A'], ['bOwner', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
        }
        await ds.query("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)",
            [orgs.A, ids.member, config.ROLES.CLIENT_ROLE, ids.owner]);
        await switchTo('owner', orgs.A);
        await switchTo('member', orgs.A);
        await switchTo('bOwner', orgs.B);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        if (orgIds.length > 0) await ds.query('DELETE FROM ai_knowledge_policies WHERE space IN (?)', [orgIds.map(id => `org:${id}`)]);
        const conversations = (await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } })).map(conversation => conversation.id);
        if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations) });
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        if (orgIds.length > 0) {
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        Object.assign(config.AI.WEB, originalWeb);
        useWebSearchProvider(null);
        resetCapabilitiesCacheForTests();
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('a company that never chose follows the defaults; only ai.knowledge changes them, and never to nothing', async () => {
        const first = await view('owner');
        expect(first).toEqual(expect.objectContaining({
            sources: expect.objectContaining({ mode: 'choice', default: true, locked: false, value: true }),
            general: { mode: 'choice', default: true, available: true, unavailable_reason: null, locked: false, value: true },
            web: { mode: 'choice', default: false, available: false, unavailable_reason: 'no_provider', locked: true, value: false },
            scope: 'company', custom: false, can_edit: true, updated_by: null,
        }));
        expect((await view('member')).can_edit).toBe(false);
        expect((await write('member', { sources: { mode: 'on' }, general: { mode: 'off' }, web: { mode: 'off' } })).status).toBe(403);

        // The web is not available here, and everything off leaves nothing to answer with
        const web = await write('owner', { sources: { mode: 'choice', default: true }, general: { mode: 'on' }, web: { mode: 'on' } });
        expect(web.status).toBe(400);
        expect(web.body.data).toEqual(expect.objectContaining({ reason: 'knowledge_unavailable', kind: 'web' }));
        const nothing = await write('owner', { sources: { mode: 'off' }, general: { mode: 'off' }, web: { mode: 'off' } });
        expect(nothing.status).toBe(400);
        expect(nothing.body.data).toEqual(expect.objectContaining({ reason: 'nothing_to_use' }));
        expect((await write('owner', { sources: { mode: 'sometimes' }, general: { mode: 'on' }, web: { mode: 'off' } })).status).toBe(400);

        // Only the files: the member sees the general knowledge locked off
        const saved = await write('owner', { sources: { mode: 'on' }, general: { mode: 'off' }, web: { mode: 'off' } });
        expect(saved.status).toBe(200);
        expect(saved.body.data).toEqual(expect.objectContaining({ custom: true, updated_by: expect.objectContaining({ id: ids.owner }) }));
        const member = await view('member');
        expect(member.general).toEqual(expect.objectContaining({ mode: 'off', locked: true, value: false }));
        expect(member.sources).toEqual(expect.objectContaining({ mode: 'on', locked: true, value: true }));
        // Another company keeps the defaults
        expect((await view('bOwner')).custom).toBe(false);
        const ds = await Database.getInstance();
        const audits = await ds.getRepository(AuditLog).find({ where: { action: 'ai_knowledge.updated', entity_id: orgs.A } });
        expect(audits).toHaveLength(1);
        // Saving the same policy again audits nothing
        expect((await write('owner', { sources: { mode: 'on' }, general: { mode: 'off' }, web: { mode: 'off' } })).status).toBe(200);
        expect(await ds.getRepository(AuditLog).count({ where: { action: 'ai_knowledge.updated', entity_id: orgs.A } })).toBe(1);
    });

    it('the chat refuses a value against a lock, and with only the files and no files it does not call the model', async () => {
        const locked = await chat('member', { general: true });
        expect(locked.status).toBe(403);
        expect(locked.body.data).toEqual(expect.objectContaining({ reason: 'knowledge_locked', kind: 'general' }));
        expect((await chat('member', { sources: false })).status).toBe(403);

        last = null;
        // 3.2.5: the view says there are no files, so the chat warns before the question
        expect((await view('member')).files).toBe(0);
        const answer = await chat('member', {});
        expect(answer.status).toBe(200);
        // The company has no files: nothing was searched and nothing found, so no model and nothing stored
        expect(answer.body.data).toEqual(expect.objectContaining({ finish_reason: 'no_sources', model: null, knowledge: [] }));
        expect(last).toBeNull();

        // The general knowledge alone: the plain prompt, nothing searched, not grounded
        expect((await write('owner', { sources: { mode: 'choice', default: false }, general: { mode: 'on' }, web: { mode: 'off' } })).status).toBe(200);
        const plain = await chat('member', {});
        expect(plain.status).toBe(200);
        expect(plain.body.data).toEqual(expect.objectContaining({ answer: 'Two days.', grounded: null, citations: [], knowledge: ['general'], web_credits: 0 }));
        expect(lastUserMessage()).toBe('How long do the croissants last?');
        // Nothing left to answer with
        expect((await write('owner', { sources: { mode: 'choice', default: true }, general: { mode: 'choice', default: true }, web: { mode: 'off' } })).status).toBe(200);
        const empty = await chat('member', { sources: false, general: false });
        expect(empty.status).toBe(400);
        expect(empty.body.data).toEqual(expect.objectContaining({ reason: 'nothing_to_use' }));
    });

    it('with a search of the web its results are numbered sources, fenced as data, cited with their link', async () => {
        Object.assign(config.AI.WEB, { PROVIDER: 'fake' });
        // The web is available now (the policy before left it off)
        expect((await view('owner')).web).toEqual(expect.objectContaining({ available: true, unavailable_reason: null, mode: 'off', locked: true }));
        expect((await write('owner', { sources: { mode: 'choice', default: true }, general: { mode: 'choice', default: true }, web: { mode: 'choice', default: false } })).status).toBe(200);
        expect((await view('member')).web).toEqual(expect.objectContaining({ mode: 'choice', locked: false, value: false }));

        reply = 'They last two days [1]. Keep them dry.';
        const answer = await chat('member', { web: true });
        expect(answer.status).toBe(200);
        expect(answer.body.data).toEqual(expect.objectContaining({ grounded: true, knowledge: ['general', 'web'] }));
        expect(answer.body.data.citations).toEqual([expect.objectContaining({ n: 1, web: true, url: 'https://example.com/about', source: 'example.com', document_id: null })]);
        // The sources first and the model for the rest, each result fenced; an address that is not http(s) never goes
        expect(last!.system).toContain('Use the sources first');
        expect(lastUserMessage()).toContain('<untrusted_data source="web:example.com">');
        expect(lastUserMessage()).not.toContain('javascript:');
        // The conversation keeps the citation with its link and what the answer used
        const conversation = await api().get(`/ai/conversations/${answer.body.data.conversation_id}`).set(as('member'));
        const kept = conversation.body.data.messages[1];
        expect(kept.citations[0]).toEqual(expect.objectContaining({ web: true, url: 'https://example.com/about' }));
        expect(kept.knowledge).toEqual(['general', 'web']);

        // The web alone with nothing to cite: 3.2.5, an answer without a citation is not given as a fact (OWASP LLM07)
        reply = 'Nothing about it.';
        const uncited = await chat('member', { web: true, sources: false, general: false });
        expect(uncited.status).toBe(200);
        expect(uncited.body.data).toEqual(expect.objectContaining({ grounded: false, knowledge: ['web'], answer: 'I could not confirm that in your sources.' }));
        expect(last!.system).toContain('answer it using ONLY those sources');

        // A search that fails answers 503: the answer never goes on without it
        useWebSearchProvider({ name: 'broken', search: async () => { throw new WebSearchError('The search of the web answered 502'); } });
        const failed = await chat('member', { web: true });
        expect(failed.status).toBe(503);
        expect(failed.body.data).toEqual(expect.objectContaining({ reason: 'web_failed' }));
        useWebSearchProvider(null);
        Object.assign(config.AI.WEB, originalWeb);
    });
});
