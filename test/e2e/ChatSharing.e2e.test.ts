import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { eventBus } from '@TenshiJS/events/EventBus';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { AiConversation, AiConversationShare, AiFeedback, AiMessage, AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { aiPrivacyHandler } from '@TenshiJS/builtin/ai/privacy/AIPrivacy';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.1.11 in multi-tenant mode: the owner of a conversation shares it, read only, with chosen members or with the whole
    organization, and stops sharing it. Who receives it reads it ("shared with me") and goes on in their own copy; they
    never write in it nor vote it, and another organization never sees it. Audited; it goes with the conversation and
    with the account. It removes only what it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant
config.TENANCY.MODE = 'multi';
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e 3.1.11 multi-tenant: sharing a conversation, read only, and going on in a copy', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let conversationId = '';

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    const share = (body: Record<string, unknown>, who = 'ana') => api().put(`/ai/conversations/${conversationId}/share`).set(as(who)).send(body);
    const read = (who: string, id = conversationId) => api().get(`/ai/conversations/${id}`).set(as(who));
    const sharedWith = async (who: string) => (await api().get('/ai/conversations/shared').set(as(who))).body.data.map((row: any) => [row.id, row.owner.name]);

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        resetCapabilitiesCacheForTests();
        resetAI();
        AIProviderFactory.useProvider(new FakeProvider({ handler: () => 'Wholesale orders can be returned within 7 days.' }));
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ana', 'marco', 'sofia', 'bOwner']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: who === 'ana' ? 'Ana' : who === 'marco' ? 'Marco' : 'Sofía', last_name: `Ejemplo ${run}`,
                password: await hashPassword(PASSWORD), role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        for (const [who, org] of [['ana', 'L'], ['bOwner', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
        }
        for (const who of ['marco', 'sofia']) {
            await ds.query("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)",
                [orgs.L, ids[who], config.ROLES.CLIENT_ROLE, ids.ana]);
        }
        await switchTo('ana', orgs.L);
        await switchTo('marco', orgs.L);
        await switchTo('sofia', orgs.L);
        await switchTo('bOwner', orgs.B);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const conversations = (await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } })).map(conversation => conversation.id);
        if (conversations.length > 0) {
            await ds.getRepository(AiConversationShare).delete({ conversation_id: In(conversations) });
            await ds.getRepository(AiFeedback).delete({ conversation_id: In(conversations) });
            await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations) });
        }
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        const orgIds = Object.values(orgs);
        if (orgIds.length > 0) {
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.query('DELETE FROM user_notifications WHERE user_receive IN (?)', [userIds]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        resetCapabilitiesCacheForTests();
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('shared with chosen members: they read it, read only; the others do not; nobody writes in it', async () => {
        const asked = await api().post('/ai/chat').set(as('ana')).send({ message: 'Can wholesale orders be returned?' });
        expect(asked.status).toBe(200);
        conversationId = asked.body.data.conversation_id;
        expect((await api().get(`/ai/conversations/${conversationId}/share`).set(as('ana'))).body.data)
            .toEqual({ conversation_id: conversationId, audience: 'none', people: [], shared_date: null });
        expect((await read('marco')).status).toBe(404);
        expect(await sharedWith('marco')).toEqual([]);

        const shared = await share({ audience: 'people', user_ids: [ids.marco] });
        expect(shared.status).toBe(200);
        expect(shared.body.data).toEqual(expect.objectContaining({ audience: 'people', people: [{ id: ids.marco, name: `Marco Ejemplo ${run}` }], changed: true }));
        expect(shared.body.data.shared_date).toEqual(expect.any(String));
        const ds = await Database.getInstance();
        expect(await ds.getRepository(AuditLog).count({ where: { action: 'ai_conversation.shared', entity_id: conversationId } })).toBe(1);
        // The same again changes nothing (and is not audited again)
        expect((await share({ audience: 'people', user_ids: [ids.marco] })).body.data.changed).toBe(false);

        const opened = await read('marco');
        expect(opened.status).toBe(200);
        expect(opened.body.data).toEqual(expect.objectContaining({ id: conversationId, read_only: true, owner: { id: ids.ana, name: `Ana Ejemplo ${run}` } }));
        expect(opened.body.data.messages).toHaveLength(2);
        expect((await read('ana')).body.data).toEqual(expect.objectContaining({ read_only: false, owner: null, shared_with: 'people' }));
        expect(await sharedWith('marco')).toEqual([[conversationId, `Ana Ejemplo ${run}`]]);
        expect((await read('sofia')).status).toBe(404);
        expect(await sharedWith('sofia')).toEqual([]);

        // Read only: no question, no vote, no sharing, no attachments
        expect((await api().post('/ai/chat').set(as('marco')).send({ conversation_id: conversationId, message: 'And for restaurants?' })).status).toBe(404);
        const answerId = opened.body.data.messages[1].id;
        expect((await api().put(`/ai/conversations/${conversationId}/messages/${answerId}/feedback`).set(as('marco')).send({ useful: true })).status).toBe(404);
        expect((await share({ audience: 'none' }, 'marco')).status).toBe(404);
        expect((await api().get(`/ai/conversations/${conversationId}/share`).set(as('marco'))).status).toBe(404);
        expect((await api().get(`/ai/conversations/${conversationId}/attachments`).set(as('marco'))).status).toBe(404);
    });

    it('refuses what is not a sharing with members of the organization', async () => {
        expect((await share({})).status).toBe(400);
        expect((await share({ audience: 'everybody' })).status).toBe(400);
        expect((await share({ audience: 'people' })).status).toBe(400);
        expect((await share({ audience: 'people', user_ids: [] })).status).toBe(400);
        expect((await share({ audience: 'organization', user_ids: [ids.marco] })).status).toBe(400);
        // Another organization, or only me
        expect((await share({ audience: 'people', user_ids: [ids.bOwner] })).status).toBe(400);
        expect((await share({ audience: 'people', user_ids: [ids.ana] })).status).toBe(400);
        // Nothing changed
        expect((await api().get(`/ai/conversations/${conversationId}/share`).set(as('ana'))).body.data.people.map((person: any) => person.id)).toEqual([ids.marco]);
    });

    it('shared with the organization: every member reads it, another organization never; stopping ends it', async () => {
        expect((await share({ audience: 'organization' })).body.data).toEqual(expect.objectContaining({ audience: 'organization', people: [], changed: true }));
        expect((await read('sofia')).body.data.read_only).toBe(true);
        expect(await sharedWith('sofia')).toEqual([[conversationId, `Ana Ejemplo ${run}`]]);
        expect((await read('bOwner')).status).toBe(404);
        expect(await sharedWith('bOwner')).toEqual([]);
        // The list of mine says it is shared, and sharing does not move it
        const mine = (await api().get('/ai/conversations').set(as('ana'))).body.data;
        expect(mine.find((row: any) => row.id === conversationId).shared_with).toBe('organization');
    });

    it('who receives it goes on in a copy of their own; the original does not change', async () => {
        const copied = await api().post(`/ai/conversations/${conversationId}/copy`).set(as('sofia'));
        expect(copied.status).toBe(200);
        expect(copied.body.data).toEqual(expect.objectContaining({ copied_from: conversationId, messages: 2, shared_with: 'none', title: 'Can wholesale orders be returned?' }));
        const copyId = copied.body.data.id;
        const next = await api().post('/ai/chat').set(as('sofia')).send({ conversation_id: copyId, message: 'And for restaurants?' });
        expect(next.status).toBe(200);
        expect((await read('sofia', copyId)).body.data.messages).toHaveLength(4);
        expect((await read('ana')).body.data.messages).toHaveLength(2);
        // The copy is of sofia: ana does not read it, and it is not shared
        expect((await read('ana', copyId)).status).toBe(404);
        // Another organization cannot copy it
        expect((await api().post(`/ai/conversations/${conversationId}/copy`).set(as('bOwner'))).status).toBe(404);

        // Stopping the sharing ends it at once
        expect((await share({ audience: 'none' })).body.data).toEqual(expect.objectContaining({ audience: 'none', shared_date: null, changed: true }));
        expect((await read('sofia')).status).toBe(404);
        expect(await sharedWith('sofia')).toEqual([]);
    });

    it('who receives it gets neither the text of a private file nor what it cost, also in the copy; the owner keeps both (3.2.3)', async () => {
        const ds = await Database.getInstance();
        const cited = [{ number: 1, source: 'Salaries.pdf', attachment: true, excerpt: 'PRIVATE SALARIES' }, { number: 2, source: 'Returns', attachment: false, excerpt: 'Within 7 days' }];
        await ds.query("UPDATE ai_messages SET citations = ?, credits = 9, input_tokens = 100, output_tokens = 20 WHERE conversation_id = ? AND role = 'assistant'",
            [JSON.stringify(cited), conversationId]);
        await share({ audience: 'people', user_ids: [ids.marco] }).expect(200);
        const answerOf = (res: any) => res.body.data.messages.find((message: any) => message.role === 'assistant');
        const seen = await read('marco');
        expect(JSON.stringify(seen.body)).not.toContain('PRIVATE');
        expect(answerOf(seen)).toEqual(expect.objectContaining({ credits: 0, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
            citations: [{ ...cited[0], excerpt: null }, cited[1]] }));
        expect(answerOf(await read('ana'))).toEqual(expect.objectContaining({ credits: 9, citations: cited }));
        const copyId = (await api().post(`/ai/conversations/${conversationId}/copy`).set(as('marco'))).body.data.id;
        expect(JSON.stringify((await read('marco', copyId)).body)).not.toContain('PRIVATE');
        expect(await ds.query("SELECT id FROM ai_messages WHERE conversation_id = ? AND citations LIKE '%PRIVATE%'", [copyId])).toEqual([]);
        // My own copy of mine keeps what is mine
        const ownCopy = (await api().post(`/ai/conversations/${conversationId}/copy`).set(as('ana'))).body.data.id;
        expect(answerOf(await read('ana', ownCopy)).citations).toEqual(cited);
    });

    it('anybody of the company finds people by their name to share with, and nobody of another one (3.2.3)', async () => {
        const people = async (who: string, q = '') => (await api().get('/ai/conversations/people').query(q === '' ? {} : { q }).set(as(who))).body.data;
        // sofia is an ordinary member: she cannot read the list of members, and needs no more than the names
        expect(await people('sofia')).toEqual([{ id: ids.ana, name: `Ana Ejemplo ${run}` }, { id: ids.marco, name: `Marco Ejemplo ${run}` }]);
        expect(await people('sofia', `mar%`)).toEqual([]);
        expect(await people('sofia', 'marco  ejem')).toEqual([{ id: ids.marco, name: `Marco Ejemplo ${run}` }]);
        expect(await people('sofia', '%')).toEqual([]);
        expect(await people('sofia', emailOf('ana'))).toEqual([]);
        expect(await people('bOwner')).toEqual([]);
        const ds = await Database.getInstance();
        await ds.query("UPDATE organization_members SET status = 'suspended' WHERE organization_id = ? AND user_id = ?", [orgs.L, ids.marco]);
        expect(await people('sofia', 'marco')).toEqual([]);
        // Who is not active any more leaves the list of who reads it, so the next change is not refused because of them
        expect((await api().get(`/ai/conversations/${conversationId}/share`).set(as('ana'))).body.data).toEqual(expect.objectContaining({ audience: 'people', people: [] }));
        await ds.query("UPDATE organization_members SET status = 'active' WHERE organization_id = ? AND user_id = ?", [orgs.L, ids.marco]);
    });

    it('only the people added now are told; with the whole company, nobody (3.2.3)', async () => {
        const publish = jest.spyOn(eventBus, 'publish');
        const told = () => publish.mock.calls.filter(call => call[0] === 'ai.conversation_shared').map(call => (call[1] as any).people);
        await share({ audience: 'people', user_ids: [ids.marco, ids.sofia] }).expect(200);
        await share({ audience: 'people', user_ids: [ids.marco, ids.sofia] }).expect(200);
        await share({ audience: 'organization' }).expect(200);
        expect(told()).toEqual([[ids.sofia]]);
        publish.mockRestore();
        const ds = await Database.getInstance();
        const bell = async () => ds.query("SELECT user_receive, notification_message FROM user_notifications WHERE notification = 'AI_CONVERSATION_SHARED' AND user_receive IN (?) AND created_date >= ?",
            [Object.values(ids), startedAt]);
        for (let i = 0; i < 60 && !(await bell()).some((row: any) => row.user_receive === ids.sofia); i++) await new Promise(resolve => setTimeout(resolve, 50));
        expect((await bell()).map((row: any) => row.user_receive)).toEqual(expect.arrayContaining([ids.marco, ids.sofia]));
        expect((await bell()).map((row: any) => row.user_receive)).not.toContain(ids.ana);
        // Which conversation, not again who shared it
        for (const row of await bell()) expect(row.notification_message).toMatch(/^[“«].+[”»]\. /);
    });

    it('stopping works without the plan, and nobody reads what was shared while the piece is off (3.2.3)', async () => {
        const features = config.AI.FEATURES as any;
        await share({ audience: 'organization' }).expect(200);
        features.SHARE = false;
        try {
            expect((await read('sofia')).status).toBe(404);
            expect((await read('ana')).status).toBe(200);
            expect((await share({ audience: 'organization' })).status).toBe(404);
            expect((await share({ audience: 'none' })).status).toBe(200);
        } finally { features.SHARE = true; }
        expect((await read('sofia')).status).toBe(404);
    });

    it('the super admin reads the conversation of another person, and only reads it (3.2.3)', async () => {
        const ds = await Database.getInstance();
        const role = (await ds.query('SELECT role_code FROM users WHERE id = ?', [ids.bOwner]))[0].role_code;
        await ds.query('UPDATE users SET role_code = ? WHERE id = ?', [config.SERVER.SUPER_ADMIN_ROLE, ids.bOwner]);
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('bOwner'), password: PASSWORD })).body.data.access_token;
        // In another company it is not there, not even for them
        expect((await read('root')).status).toBe(404);
        await ds.query("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)",
            [orgs.L, ids.bOwner, config.ROLES.CLIENT_ROLE, ids.ana]);
        await switchTo('root', orgs.L);
        expect((await read('root')).body.data).toEqual(expect.objectContaining({ read_only: true, owner: { id: ids.ana, name: `Ana Ejemplo ${run}` } }));
        await ds.query('UPDATE users SET role_code = ? WHERE id = ?', [role, ids.bOwner]);
        await ds.query('DELETE FROM organization_members WHERE organization_id = ? AND user_id = ?', [orgs.L, ids.bOwner]);
    });

    it('the sharing goes with the account of who receives it and with the conversation', async () => {
        await share({ audience: 'people', user_ids: [ids.marco, ids.sofia] }).expect(200);
        const ds = await Database.getInstance();
        await ds.transaction(manager => aiPrivacyHandler.erase!({ userId: ids.marco, manager } as any));
        expect((await ds.getRepository(AiConversationShare).find({ where: { conversation_id: conversationId } })).map(row => row.user_id)).toEqual([ids.sofia]);
        const exported: any = await aiPrivacyHandler.export!({ userId: ids.ana, manager: ds.manager } as any);
        expect(exported.conversations.find((conversation: any) => conversation.id === conversationId).shared_with).toBe('people');

        expect((await api().delete(`/ai/conversations/${conversationId}`).set(as('ana'))).status).toBe(200);
        expect(await ds.getRepository(AiConversationShare).count({ where: { conversation_id: conversationId } })).toBe(0);
    });
});
