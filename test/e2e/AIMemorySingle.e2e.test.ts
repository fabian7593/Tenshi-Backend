import request from 'supertest';
import { Express } from 'express';
import { In, Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AiConversation, AiMessage, AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { AIChatRequest } from '@TenshiJS/ai/AITypes';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    Phase 4 without companies (TENANCY.MODE single): the memory is of each person alone. There is no switch of a company (409), each person
    still turns it on, and nobody reads the memory of another. It removes only what it created.
*/

const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'single';
const run = newRunId();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e phase 4 single mode: the memory of each person', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let lastSystem = '';

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        resetCapabilitiesCacheForTests();
        resetAI();
        AIProviderFactory.useProvider(new FakeProvider({ handler: (req: AIChatRequest) => { lastSystem = req.system ?? ''; return 'Noted.'; } }));
        app = await createApp();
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
        const userIds = Object.values(ids);
        if (userIds.length > 0) {
            await ds.query('DELETE FROM ai_memories WHERE user_id IN (?)', [userIds]);
            await ds.query("DELETE FROM ai_memory_switches WHERE scope = 'person' AND subject IN (?)", [userIds]);
            const conversations = (await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } })).map(conversation => conversation.id);
            if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations) });
            await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
            await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
            await ds.query('DELETE FROM audit_logs WHERE actor_id IN (?)', [userIds]);
            await ds.query('DELETE FROM logs WHERE user_id IN (?)', [userIds]);
            await ds.query('DELETE FROM user_sessions WHERE user_id IN (?)', [userIds]);
        }
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        resetCapabilitiesCacheForTests();
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('has no company: each person turns it on, keeps their own and never reads the other one', async () => {
        const first = await api().get('/ai/memory').set(as('ana'));
        expect(first.status).toBe(200);
        expect(first.body.data).toEqual(expect.objectContaining({ active: false, person: { enabled: false }, company: null, count: 0 }));
        const company = await api().put('/ai/memory/company').set(as('ana')).send({ enabled: false });
        expect([403, 409]).toContain(company.status);
        expect((await api().put('/ai/memory/switch').set(as('ana')).send({ enabled: true })).body.data).toEqual({ enabled: true });
        const answer = await api().post('/ai/chat').set(as('ana')).send({ message: 'Recuerda que prefiero respuestas cortas. ¿Qué hago el lunes?' });
        expect(answer.body.data.memory).toEqual(expect.objectContaining({ active: true, saved: [expect.objectContaining({ text: 'prefiero respuestas cortas' })] }));
        expect(lastSystem).toContain('- prefiero respuestas cortas');
        const ds = await Database.getInstance();
        expect(await ds.query('SELECT tenant_id FROM ai_memories WHERE user_id = ?', [ids.ana])).toEqual([{ tenant_id: null }]);
        // Another person, also without a company
        expect((await api().put('/ai/memory/switch').set(as('bob')).send({ enabled: true })).status).toBe(200);
        expect((await api().get('/ai/memory').set(as('bob'))).body.data.items).toEqual([]);
        await api().post('/ai/chat').set(as('bob')).send({ message: 'Hello' });
        expect(lastSystem).not.toContain('respuestas cortas');
    });
});
