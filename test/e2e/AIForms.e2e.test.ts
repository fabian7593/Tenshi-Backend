import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { Notification } from '@TenshiJS/entity/Notification';
import { AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { aiTierService, OPEN_ACCESS } from '@TenshiJS/ai/AITiers';
import { AIChatRequest } from '@TenshiJS/ai/AITypes';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { registerAIForm, unregisterAIFormForTests } from '@TenshiJS/ai/forms/AIForms';
import { activeLanguages } from '@TenshiJS/i18n/ActiveLanguages';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.1.12, "Complete with AI": the forms registered in the server, offered only to who has their permission; the AI
    answers a proposal that follows the fields (validated, retried when it is not), never saves, and is charged and
    recorded with its prompt and version. It removes only what it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const TEST_FORM = 'ai.test_lead';

describeWithDb('e2e: Complete with AI (3.1.12)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const calls: AIChatRequest[] = [];
    const lead = (languages: string[], priority = 'high') => ({
        company: 'Panadería El Sol', seats: 12, priority, call_on: '2026-12-20', notes: null,
        greeting: Object.fromEntries(languages.map(language => [language, `Hello (${language})`])),
    });

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        resetAI();
        // A form of the module ai that every client may fill (ai.create), only for these tests
        registerAIForm({
            key: TEST_FORM, module: 'ai', permission: 'ai.create', description: 'A sales lead',
            fields: [
                { name: 'company', type: 'text', maxLength: 80, description: 'The name of the company' },
                { name: 'seats', type: 'integer', minimum: 1, maximum: 500, description: 'How many seats it needs' },
                { name: 'priority', type: 'choice', options: ['low', 'high'], description: 'How soon to call' },
                { name: 'call_on', type: 'date', description: 'When to call' },
                { name: 'notes', type: 'long_text', description: 'What else to remember' },
                { name: 'greeting', type: 'text', maxLength: 80, translatable: true, description: 'How to greet them' },
            ],
        });
        AIProviderFactory.useProvider(new FakeProvider({
            handler: (req: AIChatRequest) => {
                calls.push(req);
                const schema: any = req.responseFormat?.schema;
                if (!schema) return 'Hi';
                const last = String(req.messages[req.messages.length - 1].content);
                if (schema.properties.subject) {
                    const languages = Object.keys(schema.properties.subject.properties);
                    const per = (text: string | null) => Object.fromEntries(languages.map(language => [language, text === null ? null : `${text} (${language})`]));
                    return JSON.stringify({
                        subject: per('Scheduled maintenance'), notification_message: per('The app is down on Saturday from 2 to 4 a.m.'),
                        email_message: per('The app is down on Saturday the 14th from 2 to 4 a.m. for maintenance.'), action_text: per(null),
                        type: schema.properties.type.enum[0], required_send_email: true,
                    });
                }
                const languages = Object.keys(schema.properties.greeting.properties);
                // An answer out of the options first: the code sends it back with its problems
                if (last.includes('urgent') && !last.includes('not valid')) return JSON.stringify(lead(languages, 'urgent'));
                return JSON.stringify(lead(languages));
            },
        }));
        app = await createApp();
        const ds = await Database.getInstance();
        const user = await ds.getRepository(User).save(Object.assign(new User(), {
            email: emailOf('ana'), first_name: 'Ana', last_name: `Ejemplo ${run}`, password: await hashPassword(PASSWORD),
            role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
        }));
        ids.ana = String(user.id);
        tokens.ana = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('ana'), password: PASSWORD })).body.data.access_token;
        const admin = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD });
        tokens.admin = admin.body.data.access_token;
        ids.admin = String(admin.body.data.user?.id ?? admin.body.data.id ?? '');
    });

    afterAll(async () => {
        unregisterAIFormForTests(TEST_FORM);
        const ds = await Database.getInstance();
        await ds.getRepository(AiUsage).delete({ user_id: In([ids.ana]) });
        await ds.getRepository(AiUsage).delete({ purpose: Like('form:%'), created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('lists only the forms I may fill, with their fields and languages', async () => {
        const mine = (await api().get('/ai/forms').set(as('ana'))).body.data;
        expect(mine.map((form: any) => form.key)).toContain(TEST_FORM);
        expect(mine.map((form: any) => form.key)).not.toContain('notification.template');
        expect(mine.find((form: any) => form.key === TEST_FORM)).toEqual({
            key: TEST_FORM, module: 'ai', description: 'A sales lead', charged: true, languages: activeLanguages(),
            fields: [
                { name: 'company', type: 'text', translatable: false, max_length: 80 },
                { name: 'seats', type: 'integer', translatable: false },
                { name: 'priority', type: 'choice', translatable: false, options: ['low', 'high'] },
                { name: 'call_on', type: 'date', translatable: false },
                { name: 'notes', type: 'long_text', translatable: false, max_length: 2000 },
                { name: 'greeting', type: 'text', translatable: true, max_length: 80 },
            ],
        });
        const platform = (await api().get('/ai/forms').set(as('admin'))).body.data.map((form: any) => form.key);
        expect(platform).toEqual(expect.arrayContaining([TEST_FORM, 'notification.template']));
    });

    it('answers a proposal that follows the fields, with the values already written; charged and recorded with its prompt', async () => {
        calls.length = 0;
        const res = await api().post(`/ai/forms/${TEST_FORM}/complete`).set(as('ana'))
            .send({ description: 'A bakery that needs 12 seats, call them on the 20th', values: { company: 'Panadería El Sol', password: 'x' } });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual(expect.objectContaining({
            form: TEST_FORM, proposal: lead(activeLanguages()), filled: ['company', 'seats', 'priority', 'call_on', 'greeting'],
            languages: activeLanguages(), attempts: 1, credits: expect.any(Number), prompt: { key: 'ai.form.complete', version: expect.any(Number) },
        }));
        // The model got the fields and the languages; the values of the form only (never an unknown one), as data
        expect(calls[0].system).toContain('- seats (integer, minimum 1, maximum 500): How many seats it needs');
        expect(calls[0].system).toContain(activeLanguages().join(', '));
        expect(String(calls[0].messages[0].content)).toContain('{"company":"Panadería El Sol"}');
        expect(String(calls[0].messages[0].content)).not.toContain('password');
        const ds = await Database.getInstance();
        const usage = await ds.getRepository(AiUsage).find({ where: { user_id: ids.ana, purpose: `form:${TEST_FORM}` } });
        expect(usage).toHaveLength(1);
        expect(usage[0].prompt_key).toBe('ai.form.complete');
    });

    it('an answer that does not follow the fields goes back to the model with its problems', async () => {
        const res = await api().post(`/ai/forms/${TEST_FORM}/complete`).set(as('ana')).send({ description: 'An urgent bakery' });
        expect(res.status).toBe(200);
        expect(res.body.data.attempts).toBe(2);
        expect(res.body.data.proposal.priority).toBe('high');
    });

    it('refuses what it should, and never saves', async () => {
        expect((await api().post(`/ai/forms/${TEST_FORM}/complete`).set(as('ana')).send({})).status).toBe(400);
        expect((await api().post(`/ai/forms/${TEST_FORM}/complete`).set(as('ana')).send({ description: 'x', values: ['a'] })).status).toBe(400);
        expect((await api().post(`/ai/forms/${TEST_FORM}/complete`).set(as('ana')).send({ description: 'x', tier: 'premium' })).status).toBe(400);
        expect((await api().post('/ai/forms/ai.nothing/complete').set(as('ana')).send({ description: 'x' })).status).toBe(404);
        // Without the permission of the route that saves it
        expect((await api().post('/ai/forms/notification.template/complete').set(as('ana')).send({ description: 'x' })).status).toBe(403);
        expect((await api().post(`/ai/forms/${TEST_FORM}/complete`).set({ authorization: 'Bearer not-a-token', 'x-api-key': apiKey }).send({ description: 'x' })).status).toBe(401);

        const ds = await Database.getInstance();
        const before = await ds.getRepository(Notification).count();
        const res = await api().post('/ai/forms/notification.template/complete').set(as('admin'))
            .send({ description: 'Tell the users that on Saturday the 14th from 2 to 4 a.m. the service is down for maintenance' });
        expect(res.status).toBe(200);
        expect(Object.keys(res.body.data.proposal.subject)).toEqual(activeLanguages());
        expect(res.body.data.proposal.type).toBe(config.NOTIFICATIONS.TYPES[0]);
        expect(res.body.data.filled).toEqual(['subject', 'notification_message', 'email_message', 'type', 'required_send_email']);
        expect(await ds.getRepository(Notification).count()).toBe(before);
    });

    it('3.2.3: a plan without it closes the forms of a customer, never the ones of the platform, which the platform pays', async () => {
        const saved = { billing: config.MODULES.billing, byPlan: [...config.AI.PLAN_FEATURES] };
        config.MODULES.billing = true;
        config.AI.PLAN_FEATURES = ['complete'];
        const plan = jest.spyOn(aiTierService(), 'accessOfUser').mockResolvedValue({ ...OPEN_ACCESS, plan: 'free', features: [] });
        try {
            const refused = await api().get('/ai/forms').set(as('ana'));
            expect([refused.status, refused.body.data]).toEqual([403, { reason: 'not_in_plan', feature: 'complete' }]);
            const closed = await api().post(`/ai/forms/${TEST_FORM}/complete`).set(as('ana')).send({ description: 'A bakery' });
            expect([closed.status, closed.body.data.reason]).toEqual([403, 'not_in_plan']);

            const mine = await api().get('/ai/forms').set(as('admin'));
            expect(mine.body.data.map((form: any) => [form.key, form.charged])).toEqual([['notification.template', false]]);
            const filled = await api().post('/ai/forms/notification.template/complete').set(as('admin')).send({ description: 'Maintenance on Saturday' });
            expect([filled.status, filled.body.data.credits]).toEqual([200, 0]);
        } finally {
            plan.mockRestore();
            config.MODULES.billing = saved.billing;
            config.AI.PLAN_FEATURES = saved.byPlan;
        }
    });
});
