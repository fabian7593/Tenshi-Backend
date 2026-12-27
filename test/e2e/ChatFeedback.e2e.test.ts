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
import { AiConversation, AiFeedback, AiMessage, AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { aiPrivacyHandler } from '@TenshiJS/builtin/ai/privacy/AIPrivacy';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.1.10, useful / not useful: the owner of a conversation votes each answer (a reason when it was not useful, a
    comment), the vote keeps the model, the level and the version of the prompt of the answer, the conversation shows
    it, the counts read like the usage (the versions of the prompts only for the platform) and the comments only the
    platform reads. It goes with the conversation and with the account. It removes only what it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e: useful / not useful (3.1.10)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const feedbackOf = (conversationId: string, messageId: number | string) => `/ai/conversations/${conversationId}/messages/${messageId}/feedback`;

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        resetAI();
        AIProviderFactory.useProvider(new FakeProvider({ handler: () => 'Wholesale orders can be returned within 7 days.' }));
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
        tokens.admin = (await api().post('/auth/login').set('x-api-key', apiKey)
            .send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const conversations = (await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } })).map(conversation => conversation.id);
        await ds.getRepository(AiFeedback).delete({ user_id: In(userIds) });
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

    const ask = async (who: string, message: string) => {
        const res = await api().post('/ai/chat').set(as(who)).send({ message });
        expect(res.status).toBe(200);
        return res.body.data as { conversation_id: string; message_id: number };
    };

    it('the owner votes an answer, with a reason and a comment; it keeps what wrote the answer and the conversation shows it', async () => {
        const options = await api().get('/ai/feedback/options').set(as('ana'));
        expect(options.body.data).toEqual({ reasons: config.AI.FEEDBACK.REASONS, max_comment_chars: config.AI.FEEDBACK.MAX_COMMENT_CHARS });

        const answer = await ask('ana', 'Can wholesale orders be returned?');
        expect(answer.message_id).toEqual(expect.any(Number));
        const voted = await api().put(feedbackOf(answer.conversation_id, answer.message_id)).set(as('ana'))
            .send({ useful: false, reason: 'incomplete', comment: 'It left out the restaurants.' });
        expect(voted.status).toBe(200);
        expect(voted.body.data).toEqual(expect.objectContaining({
            message_id: answer.message_id, conversation_id: answer.conversation_id, useful: false, reason: 'incomplete', comment: 'It left out the restaurants.',
        }));

        // What wrote the answer: the model, its provider, the level and the version of the prompt "ai.chat"
        const ds = await Database.getInstance();
        const [row] = await ds.getRepository(AiFeedback).find({ where: { message_id: answer.message_id } });
        expect(row).toEqual(expect.objectContaining({ user_id: ids.ana, prompt_key: 'ai.chat', tier: 'standard' }));
        expect(row.prompt_version).toBeGreaterThan(0);
        expect([row.provider, row.model].every(value => typeof value === 'string' && value !== '')).toBe(true);

        // The conversation gives each message its id and, for the answer, my vote
        const conversation = await api().get(`/ai/conversations/${answer.conversation_id}`).set(as('ana'));
        expect(conversation.body.data.messages.map((message: any) => [message.role, message.feedback?.reason ?? null]))
            .toEqual([['user', null], ['assistant', 'incomplete']]);
        expect(conversation.body.data.messages[1].id).toBe(answer.message_id);

        // Saying it again changes it (still one vote)
        const changed = await api().put(feedbackOf(answer.conversation_id, answer.message_id)).set(as('ana')).send({ useful: true });
        expect(changed.body.data).toEqual(expect.objectContaining({ useful: true, reason: null, comment: null }));
        expect(await ds.getRepository(AiFeedback).count({ where: { message_id: answer.message_id } })).toBe(1);

        // Taken back
        expect((await api().delete(feedbackOf(answer.conversation_id, answer.message_id)).set(as('ana'))).body.data).toEqual({ message_id: answer.message_id, deleted: true });
        expect((await api().delete(feedbackOf(answer.conversation_id, answer.message_id)).set(as('ana'))).body.data.deleted).toBe(false);
    });

    it('refuses what is not a vote of the owner on an answer', async () => {
        const answer = await ask('ana', 'Can retail orders be returned?');
        const put = (who: string, messageId: number | string, body: Record<string, unknown>, conversationId = answer.conversation_id) =>
            api().put(feedbackOf(conversationId, messageId)).set(as(who)).send(body);

        expect((await put('ana', answer.message_id, {})).status).toBe(400);
        expect((await put('ana', answer.message_id, { useful: 'no' })).status).toBe(400);
        // A reason only when it was not useful, and one of the list
        expect((await put('ana', answer.message_id, { useful: true, reason: 'incomplete' })).status).toBe(400);
        const unknown = await put('ana', answer.message_id, { useful: false, reason: 'boring' });
        expect(unknown.status).toBe(400);
        const max = config.AI.FEEDBACK.MAX_COMMENT_CHARS;
        config.AI.FEEDBACK.MAX_COMMENT_CHARS = 10;
        try {
            expect((await put('ana', answer.message_id, { useful: false, comment: 'Far too long a comment.' })).status).toBe(400);
        } finally {
            config.AI.FEEDBACK.MAX_COMMENT_CHARS = max;
        }
        // The question is not an answer of the AI
        expect((await put('ana', answer.message_id - 1, { useful: true })).status).toBe(400);
        // Another person, a message of another conversation, a message that does not exist
        expect((await put('bob', answer.message_id, { useful: true })).status).toBe(404);
        const other = await ask('ana', 'Another question');
        expect((await put('ana', other.message_id, { useful: true })).status).toBe(404);
        expect((await put('ana', 'abc', { useful: true })).status).toBe(404);
        expect((await put('ana', 999999999, { useful: true })).status).toBe(404);
    });

    it('the counts read like the usage; the versions of the prompts and the comments are for the platform', async () => {
        const first = await ask('bob', 'Is there a discount for restaurants?');
        const second = await ask('bob', 'And for schools?');
        await api().put(feedbackOf(first.conversation_id, first.message_id)).set(as('bob')).send({ useful: true }).expect(200);
        await api().put(feedbackOf(second.conversation_id, second.message_id)).set(as('bob'))
            .send({ useful: false, reason: 'incorrect', comment: 'Schools have no discount.' }).expect(200);

        const byReason = await api().get('/ai/feedback/summary?group_by=reason').set(as('bob'));
        expect(byReason.status).toBe(200);
        expect(byReason.body.data.totals).toEqual({ total: 2, useful: 1, not_useful: 1, useful_percent: 50 });
        expect(byReason.body.data.rows).toEqual(expect.arrayContaining([
            { key: null, total: 1, useful: 1, not_useful: 0, useful_percent: 100 },
            { key: 'incorrect', total: 1, useful: 0, not_useful: 1, useful_percent: 0 },
        ]));
        // The versions of the prompts and the list of the comments are only for the platform
        expect((await api().get('/ai/feedback/summary?group_by=prompt').set(as('bob'))).status).toBe(400);
        expect((await api().get('/ai/feedback/summary?prompt_key=ai.chat').set(as('bob'))).status).toBe(400);
        expect((await api().get('/ai/feedback/summary?scope=platform').set(as('bob'))).status).toBe(403);
        expect((await api().get('/ai/feedback').set(as('bob'))).status).toBe(403);
        expect((await api().get('/ai/usage/summary?group_by=prompt').set(as('bob'))).status).toBe(400);

        const byPrompt = await api().get(`/ai/feedback/summary?scope=platform&group_by=prompt&prompt_key=ai.chat&user_id=${ids.bob}`).set(as('admin'));
        expect(byPrompt.status).toBe(200);
        expect(byPrompt.body.data.rows).toEqual([expect.objectContaining({ key: expect.stringMatching(/^ai\.chat@\d+$/), total: 2, useful: 1 })]);
        const usage = await api().get(`/ai/usage/summary?scope=platform&group_by=prompt&user_id=${ids.bob}`).set(as('admin'));
        expect(usage.body.data.rows).toEqual([expect.objectContaining({ key: byPrompt.body.data.rows[0].key, calls: 2 })]);

        const listed = await api().get('/ai/feedback?useful=false&reason=incorrect&size=50').set(as('admin'));
        expect(listed.status).toBe(200);
        const mine = listed.body.data.filter((row: any) => row.user_id === ids.bob);
        expect(mine).toEqual([expect.objectContaining({ message_id: second.message_id, useful: false, reason: 'incorrect', comment: 'Schools have no discount.',
                                                        prompt_key: 'ai.chat' })]);
        expect(mine[0]).not.toHaveProperty('content');
    });

    it('the votes go with the conversation, are in the privacy export and go with the account', async () => {
        const kept = await ask('bob', 'What are the opening hours?');
        await api().put(feedbackOf(kept.conversation_id, kept.message_id)).set(as('bob')).send({ useful: false, reason: 'other', comment: 'Old hours.' }).expect(200);
        const gone = await ask('bob', 'Where is the store?');
        await api().put(feedbackOf(gone.conversation_id, gone.message_id)).set(as('bob')).send({ useful: true }).expect(200);

        const ds = await Database.getInstance();
        expect((await api().delete(`/ai/conversations/${gone.conversation_id}`).set(as('bob'))).status).toBe(200);
        expect(await ds.getRepository(AiFeedback).count({ where: { message_id: gone.message_id } })).toBe(0);

        const exported: any = await aiPrivacyHandler.export!({ userId: ids.bob, manager: ds.manager } as any);
        expect(exported.feedback).toEqual(expect.arrayContaining([
            expect.objectContaining({ conversation_id: kept.conversation_id, message_id: kept.message_id, useful: false, reason: 'other', comment: 'Old hours.' }),
        ]));
        await ds.transaction(manager => aiPrivacyHandler.erase!({ userId: ids.bob, manager } as any));
        expect(await ds.getRepository(AiFeedback).count({ where: { user_id: ids.bob } })).toBe(0);
    });

    it('3.1.11: in single mode there is nobody to share with, and nothing is shared with me; a copy of my own works', async () => {
        const answer = await ask('ana', 'Something to keep');
        const shared = await api().put(`/ai/conversations/${answer.conversation_id}/share`).set(as('ana')).send({ audience: 'organization' });
        expect(shared.status).toBe(409);
        expect((await api().get('/ai/conversations/shared').set(as('ana'))).body.data).toEqual([]);
        const copied = await api().post(`/ai/conversations/${answer.conversation_id}/copy`).set(as('ana'));
        expect(copied.body.data).toEqual(expect.objectContaining({ copied_from: answer.conversation_id, messages: 2 }));
        expect((await api().post(`/ai/conversations/${answer.conversation_id}/copy`).set(as('bob'))).status).toBe(404);
    });

    it('3.1.13: without the embeddings the search finds my conversations by their words, never the ones of others', async () => {
        const mine = await ask('ana', 'Do restaurants get the wholesale price?');
        await ask('bob', 'Do restaurants get the wholesale price too?');
        const found = await api().get('/ai/search?q=wholesale%20restaurants').set(as('ana'));
        expect(found.status).toBe(200);
        expect(found.body.data.mode).toBe('keywords');
        const hits = found.body.data.conversations;
        expect(hits.map((hit: any) => hit.conversation_id)).toContain(mine.conversation_id);
        expect(hits.every((hit: any) => hit.owner === null && hit.matched_by.join() === 'keywords')).toBe(true);
        const bobs = (await api().get('/ai/search?q=wholesale%20restaurants').set(as('bob'))).body.data.conversations.map((hit: any) => hit.conversation_id);
        expect(bobs).not.toContain(mine.conversation_id);
    });
});
