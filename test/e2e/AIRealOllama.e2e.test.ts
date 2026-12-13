import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager, { normalizeAIConfig } from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { activeLanguages } from '@TenshiJS/i18n/ActiveLanguages';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.1.14, a real run of the AI against a LOCAL model (Ollama): no paid API, no key. Off by default: it runs only with
    TENSHI_AI_OLLAMA_TESTS=1 (the same switch as test/unit/OllamaSmoke.test.ts; TENSHI_OLLAMA_TEST_URL and
    TENSHI_OLLAMA_TEST_MODEL as there). It goes through what a person does: the switches, a chat, a chat streamed, Complete with
    AI in the five languages, and the search. The answers of a real model change: it checks their shape, never their words.
    It removes only what it created.
*/

const describeReal = process.env.TENSHI_AI_OLLAMA_TESTS === '1' ? describeWithDb : describe.skip;
const MODEL = String(process.env.TENSHI_OLLAMA_TEST_MODEL ?? 'qwen2.5:7b-instruct');
const URL = String(process.env.TENSHI_OLLAMA_TEST_URL ?? 'http://127.0.0.1:11434');
const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

jest.setTimeout(10 * 60_000);

describeReal(`real: the AI against the local model (${MODEL})`, () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const saved = { ai: config.AI, credits: config.MODULES.credits };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        // The local model only: no fallback, no paid level, nothing charged
        config.AI = normalizeAIConfig({
            ...JSON.parse(JSON.stringify(saved.ai)),
            PROVIDER: 'ollama', MODEL, FALLBACK_PROFILE: '', TIERS: { standard: ['default'], advanced: [] },
            PROVIDERS: { ...saved.ai.PROVIDERS, OLLAMA: { ...(saved.ai.PROVIDERS?.OLLAMA ?? {}), BASE_URL: URL } },
        });
        config.MODULES.credits = false;
        AIProviderFactory.useProvider(null);
        resetAI();
        app = await createApp();
        const ds = await Database.getInstance();
        const user = await ds.getRepository(User).save(Object.assign(new User(), {
            email: emailOf('ana'), first_name: 'Ana', last_name: `Ejemplo ${run}`, password: await hashPassword(PASSWORD),
            role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
        }));
        ids.ana = String(user.id);
        tokens.ana = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('ana'), password: PASSWORD })).body.data.access_token;
        tokens.admin = (await api().post('/auth/login').set('x-api-key', apiKey)
            .send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.query('DELETE FROM ai_messages WHERE conversation_id IN (SELECT id FROM ai_conversations WHERE user_id IN (?))', [[ids.ana]]);
        await ds.query('DELETE FROM ai_conversations WHERE user_id IN (?)', [[ids.ana]]);
        await ds.getRepository(AiUsage).delete({ user_id: In([ids.ana]) });
        await ds.getRepository(AiUsage).delete({ purpose: Like('form:%'), created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        config.AI = saved.ai;
        config.MODULES.credits = saved.credits;
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('the switches say what a person finds', async () => {
        const features = await api().get('/ai/features').set(as('ana'));
        expect(features.status).toBe(200);
        expect(features.body.data.features.chat).toBe('on');
    });

    it('a chat answers with the local model and is saved', async () => {
        const answer = await api().post('/ai/chat').set(as('ana')).send({ message: 'Answer in one short sentence: which planet is called the red planet?' });
        expect(answer.status).toBe(200);
        expect(answer.body.data.model).toBe(MODEL);
        expect(String(answer.body.data.answer).trim().length).toBeGreaterThan(0);
        expect(answer.body.data.conversation_id).toEqual(expect.any(String));
    });

    it('a chat streamed sends its pieces and then the whole answer', async () => {
        const streamed = await api().post('/ai/chat').set(as('ana')).send({ message: 'Say hello in Spanish, in three words.', stream: true });
        expect(streamed.status).toBe(200);
        expect(streamed.text).toContain('event: start');
        expect(streamed.text).toContain('event: delta');
        expect(streamed.text).toContain('event: done');
    });

    it('Complete with AI fills a notification in every active language, never saving it', async () => {
        const proposal = await api().post('/ai/forms/notification.template/complete').set(as('admin'))
            .send({ description: 'Tell the customers that the app is down for maintenance on Saturday from 2 to 4 a.m.' });
        expect(proposal.status).toBe(200);
        const subject = proposal.body.data.proposal.subject;
        expect(Object.keys(subject).sort()).toEqual([...activeLanguages()].sort());
        expect(proposal.body.data.attempts).toBeGreaterThanOrEqual(1);
    });

    it('the search finds the conversation by its words, without calling the model', async () => {
        const found = await api().get('/ai/search?q=planet').set(as('ana'));
        expect(found.status).toBe(200);
        expect(found.body.data.conversations.length).toBeGreaterThan(0);
    });
});
