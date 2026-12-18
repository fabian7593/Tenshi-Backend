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
import { Job } from '@TenshiJS/entity/Job';
import { EmbeddingVector } from '@TenshiJS/entity/EmbeddingVector';
import { EmbeddingModel } from '@TenshiJS/entity/EmbeddingModel';
import { RagDocument } from '@TenshiJS/entity/RagDocument';
import { RagDocumentVersion } from '@TenshiJS/entity/RagDocumentVersion';
import { RagChunk } from '@TenshiJS/entity/RagChunk';
import { RAG_INGEST_JOB } from '@TenshiJS/ai/rag/RagService';
import { EMBEDDINGS_REINDEX_JOB } from '@TenshiJS/embeddings/EmbeddingIndex';
import { useEmbedder } from '@TenshiJS/embeddings/EmbedderFactory';
import { AiConversation, AiConversationShare, AiMessage, AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { AIChatRequest } from '@TenshiJS/ai/AITypes';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { AI_INDEX_MESSAGES_JOB, AI_MESSAGE_SOURCE, conversationScopeKey } from '@TenshiJS/ai/search/ConversationIndex';
import { aiPrivacyHandler } from '@TenshiJS/builtin/ai/privacy/AIPrivacy';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.1.13 in multi-tenant mode with the embeddings on (the fake embedder): the search by meaning finds the sources of the
    company and the conversations a person may read (theirs, and the ones shared with them), by their words and by their
    vectors. The messages get their vectors by a job after each answer; they go with the conversation and with the account.
    Another organization never sees them. It removes only what it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: multi-tenant, the vectors (MariaDB 11.7+) and the embeddings of the fake embedder
config.TENANCY.MODE = 'multi';
config.MODULES.vector = true;
config.MODULES.embeddings = true;
config.EMBEDDINGS.PROVIDER = 'fake';
const FAKE_MODEL = 'fake:hashing-384';
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

const ANSWERS: Array<[string, string]> = [
    ['shipping', 'Delivery inside the city costs 2500 colones and takes one day.'],
    ['open', 'The bakery opens at 7 in the morning.'],
    ['flour', 'The supplier pays the transport of the flour.'],
];

describeWithDb('e2e 3.1.13 multi-tenant: the search by meaning over the sources and the conversations a person may read', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const conversations: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    const ask = async (who: string, message: string) => {
        const res = await api().post('/ai/chat').set(as(who)).send({ message });
        expect(res.status).toBe(200);
        return res.body.data.conversation_id as string;
    };
    const search = async (who: string, q: string, extra = '') => {
        const res = await api().get(`/ai/search?q=${encodeURIComponent(q)}${extra}`).set(as(who));
        expect(res.status).toBe(200);
        return res.body.data;
    };
    const vectorsOf = async (owner: string) => (await Database.getInstance()).getRepository(EmbeddingVector)
        .count({ where: { source: AI_MESSAGE_SOURCE, scope_key: conversationScopeKey(owner) } });

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        resetCapabilitiesCacheForTests();
        resetAI();
        useEmbedder(null);
        AIProviderFactory.useProvider(new FakeProvider({
            handler: (req: AIChatRequest) => {
                const question = String(req.messages[req.messages.length - 1].content).toLowerCase();
                return ANSWERS.find(([word]) => question.includes(word))?.[1] ?? 'I do not know.';
            },
        }));
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ana', 'marco', 'bOwner']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: who === 'marco' ? 'Marco' : 'Ana', last_name: `Ejemplo ${run}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        for (const [who, org] of [['ana', 'L'], ['bOwner', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
        }
        await ds.query("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)",
            [orgs.L, ids.marco, config.ROLES.CLIENT_ROLE, ids.ana]);
        await switchTo('ana', orgs.L);
        await switchTo('marco', orgs.L);
        await switchTo('bOwner', orgs.B);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const conversationIds = (await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } })).map(conversation => conversation.id);
        for (const id of conversationIds) await ds.getRepository(Job).delete({ idempotency_key: Like(`${AI_INDEX_MESSAGES_JOB}:${id}:%`) });
        for (const id of userIds) await ds.getRepository(EmbeddingVector).delete({ scope_key: conversationScopeKey(id) });
        if (conversationIds.length > 0) {
            await ds.getRepository(AiConversationShare).delete({ conversation_id: In(conversationIds) });
            await ds.getRepository(AiMessage).delete({ conversation_id: In(conversationIds) });
        }
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        const orgIds = Object.values(orgs);
        const documents = await ds.getRepository(RagDocument).find({ where: { space: In(orgIds.map(id => `org:${id}`)) } });
        if (documents.length > 0) {
            const documentIds = documents.map(document => document.id);
            for (const id of documentIds) await ds.getRepository(Job).delete({ idempotency_key: Like(`${RAG_INGEST_JOB}:${id}:%`) });
            const chunks = await ds.getRepository(RagChunk).find({ where: { document_id: In(documentIds) } });
            if (chunks.length > 0) await ds.getRepository(EmbeddingVector).delete({ source: 'rag_chunk', source_id: In(chunks.map(chunk => String(chunk.id))) });
            await ds.getRepository(RagChunk).delete({ document_id: In(documentIds) });
            await ds.getRepository(RagDocumentVersion).delete({ document_id: In(documentIds) });
            await ds.getRepository(RagDocument).delete({ id: In(documentIds) });
        }
        const models = await ds.getRepository(EmbeddingModel).find({ where: { model: FAKE_MODEL } });
        for (const model of models) await ds.getRepository(Job).delete({ idempotency_key: Like(`${EMBEDDINGS_REINDEX_JOB}:${model.id}:%`) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        if (orgIds.length > 0) {
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        config.MODULES.embeddings = false;
        config.MODULES.vector = false;
        useEmbedder(null);
        resetCapabilitiesCacheForTests();
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('each answer gets its vectors by a job; a person finds their conversations by words and by vectors', async () => {
        conversations.shipping = await ask('ana', 'How much is shipping inside the city?');
        conversations.open = await ask('ana', 'What time do we open?');
        conversations.flour = await ask('marco', 'Who pays the flour?');
        await worker.runUntilIdle();
        expect(await vectorsOf(ids.ana)).toBe(4);
        expect(await vectorsOf(ids.marco)).toBe(2);

        const found = await search('ana', 'delivery costs in the city');
        expect(found.mode).toBe('hybrid');
        expect(found.conversations[0]).toEqual(expect.objectContaining({
            conversation_id: conversations.shipping, title: 'How much is shipping inside the city?', role: 'assistant', owner: null,
            excerpt: 'Delivery inside the city costs 2500 colones and takes one day.',
        }));
        expect(found.conversations[0].matched_by).toEqual(expect.arrayContaining(['keywords', 'vectors']));
        // One per conversation, and only the ones of ana
        const conversationIds = found.conversations.map((hit: any) => hit.conversation_id);
        expect(new Set(conversationIds).size).toBe(conversationIds.length);
        expect(conversationIds).not.toContain(conversations.flour);
        expect((await search('ana', 'delivery costs', '&limit=1')).conversations).toHaveLength(1);
    });

    it('finds the conversations shared with me, with their owner; another organization never', async () => {
        expect((await search('ana', 'transport of the flour')).conversations.map((hit: any) => hit.conversation_id)).not.toContain(conversations.flour);
        expect((await api().put(`/ai/conversations/${conversations.flour}/share`).set(as('marco')).send({ audience: 'organization' })).status).toBe(200);
        const shared = (await search('ana', 'transport of the flour')).conversations.find((hit: any) => hit.conversation_id === conversations.flour);
        expect(shared).toEqual(expect.objectContaining({ owner: { id: ids.marco, name: `Marco Ejemplo ${run}` } }));
        expect((await search('bOwner', 'transport of the flour')).conversations).toEqual([]);
        expect((await search('bOwner', 'delivery costs in the city')).conversations).toEqual([]);
    });

    it('finds the sources of the company with the same search', async () => {
        const added = await api().post('/rag/documents').set(as('ana'))
            .send({ source: 'shipping-policy.md', text: 'Delivery inside the city costs 2500 colones. Outside the city it costs 4000.' });
        expect(added.status).toBe(200);
        await worker.runUntilIdle();
        const found = await search('ana', 'how much does delivery cost');
        expect(found.sources[0]).toEqual(expect.objectContaining({ source: 'shipping-policy.md', from_agency: false }));
        expect(found.sources[0].excerpt).toContain('Delivery inside the city costs 2500 colones');
        expect((await search('bOwner', 'how much does delivery cost')).sources).toEqual([]);
    });

    it('3.2.3: a long file is one result, its best part, and leaves room for the others', async () => {
        const add = (source: string, text: string) => api().post('/rag/documents').set(as('ana')).send({ source, text });
        const page = (n: number) => `Catalog page ${n}. Wedding cakes are ordered with notice, and every cake of this page has its own price. `.repeat(9);
        expect((await add('catalog.md', [1, 2, 3, 4, 5].map(page).join('\n\n'))).status).toBe(200);
        expect((await add('cakes-faq.md', 'Wedding cakes need two weeks of notice.')).status).toBe(200);
        await worker.runUntilIdle();
        const ds = await Database.getInstance();
        const [{ chunks }] = await ds.query("SELECT COUNT(*) AS chunks FROM rag_chunks WHERE document_id = (SELECT MAX(id) FROM rag_documents WHERE source = 'catalog.md')");
        expect(Number(chunks)).toBeGreaterThan(2);
        const names = (await search('ana', 'wedding cakes notice', '&limit=3')).sources.map((hit: any) => hit.source);
        expect(names.filter((name: string) => name === 'catalog.md')).toHaveLength(1);
        expect(names).toContain('cakes-faq.md');
    });

    it('refuses a search without what to look for', async () => {
        expect((await api().get('/ai/search').set(as('ana'))).status).toBe(400);
        expect((await api().get('/ai/search?q=x&limit=0').set(as('ana'))).status).toBe(400);
        expect((await api().get(`/ai/search?q=${'x'.repeat(301)}`).set(as('ana'))).status).toBe(400);
    });

    it('the vectors go with the conversation and with the account', async () => {
        expect((await api().delete(`/ai/conversations/${conversations.open}`).set(as('ana'))).status).toBe(200);
        expect(await vectorsOf(ids.ana)).toBe(2);
        const ds = await Database.getInstance();
        await ds.transaction(manager => aiPrivacyHandler.erase!({ userId: ids.marco, manager } as any));
        expect(await vectorsOf(ids.marco)).toBe(0);
        expect((await search('ana', 'transport of the flour')).conversations.map((hit: any) => hit.conversation_id)).not.toContain(conversations.flour);
    });
});
