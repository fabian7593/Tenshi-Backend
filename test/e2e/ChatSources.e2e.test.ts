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
import { AiConversation, AiMessage, AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { RAG_INGEST_JOB } from '@TenshiJS/ai/rag/RagService';
import { RAG_DOCUMENTS_METRIC } from '@TenshiJS/ai/rag/RagLimits';
import { planCodeOf } from '@TenshiJS/features/FeatureFlags';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { ragPrivacyHandler } from '@TenshiJS/builtin/rag/privacy/RagPrivacy';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.1.9: the chat reads the sources of my space when asked (sources: true) and the attachments of the conversation always;
    the answer cites them and the citations stay with the message; nothing found answers without calling the model. The
    attachments are only of their conversation (another person gets 404), they can be removed, saved in the sources, and they
    go with the conversation and with the account. The plan limits of the sources answer 402 rag_limit, and GET /rag/limits
    shows them before an upload. Single mode, keywords only (the module embeddings is off, as by default). It removes only
    what it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e: the chat with sources and attachments, and the limits of the sources (3.1.9)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    const documentIds = new Set<number>();
    const undoPlan: Array<() => Promise<unknown>> = [];

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        resetAI();
        // A question with numbered sources answers citing the first one; any other, a plain text
        AIProviderFactory.useProvider(new FakeProvider({
            handler: (req) => (req.system?.includes('comes with numbered sources') ? 'It says so in the first source [1].' : null),
        }));
        app = await createApp();
        // The search here is the one by words: a project with a module that needs the embeddings has them on
        config.MODULES.embeddings = false;
        const ds = await Database.getInstance();
        for (const who of ['ana', 'bob']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        for (const step of undoPlan.reverse()) await step();
        getPlanCatalog().invalidate();
        const userIds = Object.values(ids);
        const conversations = (await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } })).map(conversation => conversation.id);
        const spaces = [...userIds, ...conversations.map(id => `conv:${id}`)];
        const documents = (await ds.query('SELECT id FROM rag_documents WHERE space IN (?) OR user_id IN (?)', [spaces, userIds])).map((row: any) => Number(row.id));
        for (const id of new Set([...documentIds, ...documents])) {
            await ds.getRepository(Job).delete({ idempotency_key: Like(`${RAG_INGEST_JOB}:${id}:%`) });
        }
        if (documents.length > 0) {
            await ds.query('DELETE FROM rag_chunks WHERE document_id IN (?)', [documents]);
            await ds.query('DELETE FROM rag_document_versions WHERE document_id IN (?)', [documents]);
            await ds.query('DELETE FROM rag_documents WHERE id IN (?)', [documents]);
        }
        if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations) });
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const ingest = async (who: string, body: Record<string, unknown>) => {
        const res = await api().post('/rag/documents').set(as(who)).send(body);
        if (res.body?.data?.id) documentIds.add(res.body.data.id);
        return res;
    };
    const attach = async (who: string, conversationId: string, body: Record<string, unknown>) => {
        const res = await api().post(`/ai/conversations/${conversationId}/attachments`).set(as(who)).send(body);
        if (res.body?.data?.id) documentIds.add(res.body.data.id);
        return res;
    };
    const conversationsOf = async (who: string) => (await Database.getInstance()).getRepository(AiConversation).count({ where: { user_id: ids[who] } });

    it('with sources the answer cites them and keeps the citations; nothing found answers without the model', async () => {
        await ingest('ana', { source: 'refunds.md', text: 'Refund policy. You can ask for a refund within 30 days of the purchase.' });
        await worker.runUntilIdle();

        const asked = await api().post('/ai/chat').set(as('ana')).send({ message: 'How many days for a refund?', sources: true });
        expect(asked.status).toBe(200);
        expect(asked.body.data).toEqual(expect.objectContaining({ answer: 'It says so in the first source [1].', grounded: true }));
        expect(asked.body.data.citations).toEqual([expect.objectContaining({ n: 1, source: 'refunds.md', attachment: false, from_agency: false })]);
        const conversation = await api().get(`/ai/conversations/${asked.body.data.conversation_id}`).set(as('ana'));
        expect(conversation.body.data.messages.map((message: any) => message.citations.map((citation: any) => citation.source)))
            .toEqual([[], ['refunds.md']]);

        // Without sources it reads nothing (3.1.19: the sources are on by default, "Our files first")
        const plain = await api().post('/ai/chat').set(as('ana')).send({ message: 'How many days for a refund?', sources: false });
        expect(plain.body.data).toEqual(expect.objectContaining({ citations: [], grounded: null }));
        expect(plain.body.data.answer).not.toContain('[1]');

        // Nothing found with only the sources (3.1.19: general false; 3.1.23: without the app, where the model could look too): no model, nothing stored, nothing charged
        const before = await conversationsOf('ana');
        const nothing = await api().post('/ai/chat').set(as('ana')).send({ message: 'zebra quantum telescope', sources: true, general: false, app: false });
        expect(nothing.status).toBe(200);
        expect(nothing.body.data).toEqual(expect.objectContaining({ finish_reason: 'no_sources', conversation_id: null, citations: [], grounded: false, model: null }));
        expect(await conversationsOf('ana')).toBe(before);
        // The sources of ana are not bob's
        expect((await api().post('/ai/chat').set(as('bob')).send({ message: 'How many days for a refund?', sources: true, general: false, app: false })).body.data.finish_reason).toBe('no_sources');
        // sources must be true or false
        expect((await api().post('/ai/chat').set(as('ana')).send({ message: 'Hi', sources: 'yes' })).status).toBe(400);
    });

    it('an attachment is only of its conversation, is read by its questions, can be removed or saved, and goes with it', async () => {
        const created = await api().post('/ai/conversations').set(as('ana')).send({ title: 'contract.pdf' });
        expect(created.status).toBe(200);
        expect(created.body.data).toEqual(expect.objectContaining({ title: 'contract.pdf' }));
        const id = created.body.data.id;

        const added = await attach('ana', id, { source: 'contract.pdf', text: 'Supplier contract. Late deliveries pay a penalty of two percent per day.' });
        expect(added.status).toBe(200);
        expect(added.body.data).toEqual(expect.objectContaining({ conversation_id: id, source: 'contract.pdf', status: 'queued' }));
        // Another person does not see nor add attachments of this conversation
        expect((await api().get(`/ai/conversations/${id}/attachments`).set(as('bob'))).status).toBe(404);
        expect((await attach('bob', id, { source: 'x.md', text: 'x' })).status).toBe(404);
        await worker.runUntilIdle();
        expect((await api().get(`/ai/conversations/${id}/attachments`).set(as('ana'))).body.data)
            .toEqual([expect.objectContaining({ source: 'contract.pdf', status: 'indexed', chunk_count: 1 })]);

        // 3.1.27: its owner reads it and downloads it; nobody else
        const one = `/ai/conversations/${id}/attachments/${added.body.data.id}`;
        const text = await api().get(`${one}/text`).set(as('ana'));
        expect(text.body.data).toEqual(expect.objectContaining({ source: 'contract.pdf', cut: false, can_download: true }));
        const file = await api().get(`${one}/file`).set(as('ana'));
        expect({ status: file.status, text: file.text }).toEqual({ status: 200, text: text.body.data.text });
        for (const path of ['text', 'file']) expect((await api().get(`${one}/${path}`).set(as('bob'))).status).toBe(404);

        // Its questions read it, without sources; the sources of ana do not have it
        const asked = await api().post('/ai/chat').set(as('ana')).send({ conversation_id: id, message: 'What penalty for late deliveries?' });
        expect(asked.body.data.citations).toEqual([expect.objectContaining({ source: 'contract.pdf', attachment: true })]);
        expect((await api().post('/rag/search').set(as('ana')).send({ query: 'penalty late deliveries' })).body.data.hits).toEqual([]);

        // The most a conversation keeps (AI.CHAT.MAX_ATTACHMENTS)
        const max = config.AI.CHAT.MAX_ATTACHMENTS;
        config.AI.CHAT.MAX_ATTACHMENTS = 1;
        try {
            expect((await attach('ana', id, { source: 'more.md', text: 'More text.' })).status).toBe(409);
        } finally {
            config.AI.CHAT.MAX_ATTACHMENTS = max;
        }

        // Saved: it becomes a source of ana and leaves the conversation (audited)
        const saved = await api().post(`/ai/conversations/${id}/attachments/${added.body.data.id}/save`).set(as('ana'));
        expect(saved.status).toBe(200);
        expect(saved.body.data).toEqual(expect.objectContaining({ source: 'contract.pdf', collection: 'default', changed: true, status: 'queued' }));
        documentIds.add(saved.body.data.id);
        expect((await api().get(`/ai/conversations/${id}/attachments`).set(as('ana'))).body.data).toEqual([]);
        expect((await api().get('/rag/documents').set(as('ana'))).body.data.map((document: any) => document.source)).toContain('contract.pdf');
        const ds = await Database.getInstance();
        const audits = await ds.getRepository(AuditLog).find({ where: { action: 'rag_document.ingested', entity_id: String(saved.body.data.id) } });
        expect(audits.map(audit => JSON.parse(String(audit.changes)).from_conversation)).toEqual([id]);

        // Removed for good
        const notes = await attach('ana', id, { source: 'notes.md', text: 'Meeting notes about the delivery dates.' });
        await worker.runUntilIdle();
        expect((await api().delete(`/ai/conversations/${id}/attachments/${notes.body.data.id}`).set(as('ana'))).body.data).toEqual({ id: notes.body.data.id, deleted: true });
        expect(await ds.query('SELECT id FROM rag_documents WHERE id = ?', [notes.body.data.id])).toEqual([]);
        expect(await ds.query('SELECT id FROM rag_chunks WHERE document_id = ?', [notes.body.data.id])).toEqual([]);

        // The conversation takes its attachments with it
        const temp = await attach('ana', id, { source: 'temp.md', text: 'A temporary file of this chat.' });
        await worker.runUntilIdle();
        expect((await api().delete(`/ai/conversations/${id}`).set(as('ana'))).status).toBe(200);
        expect(await ds.query('SELECT id FROM rag_documents WHERE space = ?', [`conv:${id}`])).toEqual([]);
        expect(await ds.query('SELECT id FROM rag_chunks WHERE document_id = ?', [temp.body.data.id])).toEqual([]);
    });

    it('the privacy export has my attachments and the erasure deletes them', async () => {
        const conversation = (await api().post('/ai/conversations').set(as('bob')).send({})).body.data;
        expect(conversation.title).toBe('Conversation');
        const attached = await attach('bob', conversation.id, { source: 'private.md', text: 'Something private of bob.' });
        await worker.runUntilIdle();
        const ds = await Database.getInstance();
        const exported: any = await ragPrivacyHandler.export!({ userId: ids.bob, manager: ds.manager } as any);
        expect(exported.documents).toEqual([expect.objectContaining({ source: 'private.md', conversation_id: conversation.id })]);
        await ds.transaction(manager => ragPrivacyHandler.erase!({ userId: ids.bob, manager } as any));
        expect(await ds.query('SELECT id FROM rag_documents WHERE id = ?', [attached.body.data.id])).toEqual([]);
        expect(await ds.query('SELECT id FROM rag_chunks WHERE document_id = ?', [attached.body.data.id])).toEqual([]);
    });

    it('GET /rag/limits shows the limits before an upload, and a source past rag.documents answers 402 rag_limit', async () => {
        const limits = await api().get('/rag/limits?chars=4000').set(as('ana'));
        expect(limits.status).toBe(200);
        const used = limits.body.data.documents.used;
        expect(used).toBeGreaterThanOrEqual(2);
        expect(limits.body.data).toEqual(expect.objectContaining({ max_document_chars: config.AI.LIMITS.MAX_DOCUMENT_CHARS, index_credits: 0 }));
        // A few hundred characters are 0.00 MB (two decimals)
        expect(limits.body.data.storage_mb.used).toBe(0);
        expect((await api().get('/rag/limits?chars=-1').set(as('ana'))).status).toBe(400);

        // The plan of ana keeps as many sources as she has
        const ds = await Database.getInstance();
        const plan = await planCodeOf({ id: ids.ana });
        expect(plan).not.toBeNull();
        const [planRow] = await ds.query('SELECT id FROM plans WHERE code = ?', [plan]);
        const [existing] = await ds.query('SELECT id, limit_value FROM plan_limits WHERE plan_id = ? AND metric = ?', [planRow.id, RAG_DOCUMENTS_METRIC]);
        if (existing) {
            await ds.query('UPDATE plan_limits SET limit_value = ? WHERE id = ?', [used, existing.id]);
            undoPlan.push(() => ds.query('UPDATE plan_limits SET limit_value = ? WHERE id = ?', [existing.limit_value, existing.id]));
        } else {
            const inserted = await ds.query('INSERT INTO plan_limits (plan_id, metric, limit_value) VALUES (?, ?, ?)', [planRow.id, RAG_DOCUMENTS_METRIC, used]);
            undoPlan.push(() => ds.query('DELETE FROM plan_limits WHERE id = ?', [inserted.insertId]));
        }
        getPlanCatalog().invalidate();

        const refused = await ingest('ana', { source: 'one-more.md', text: 'One source too many.' });
        expect(refused.status).toBe(402);
        expect(refused.body.data).toEqual(expect.objectContaining({ reason: 'rag_limit', metric: RAG_DOCUMENTS_METRIC, limit: used, used, plan }));
        // A new text of a source it has is not one more
        expect((await ingest('ana', { source: 'refunds.md', text: 'Refund policy. A refund within 30 days.' })).status).toBe(200);
        expect((await api().get('/rag/limits').set(as('ana'))).body.data.documents).toEqual({ used, limit: used });
        // GET /me/usage counts them as they are now (single mode too)
        const usage = await api().get('/me/usage').set(as('ana'));
        expect(usage.body.data.metrics).toEqual(expect.arrayContaining([expect.objectContaining({ metric: RAG_DOCUMENTS_METRIC, used, limit: used })]));
    });
});
