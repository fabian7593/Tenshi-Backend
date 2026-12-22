import request from 'supertest';
import jsonwebtoken from 'jsonwebtoken';
import { randomUUID } from 'crypto';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AiConversation, AiInstruction, AiMessage, AiRun, AiRunStep, AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { AIError } from '@TenshiJS/ai/AIErrors';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { aiChatService } from '@TenshiJS/builtin/ai/services/AIChatService';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { prompts, resetPromptRegistry } from '@TenshiJS/ai/prompts/PromptRegistry';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { createApp } from '@TenshiJS/app/App';
import { signAccessToken } from '../support/http';
import { requiredConsents } from '../support/consents';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useAnalystRole } from '../support/rbac';

/*
    The AI routes end to end with the fake provider (no network, no keys): authentication and roles,
    chat memory and its ownership, streaming, structured output, embeddings, the agents with their
    trace, usage per user, errors of the provider and the rate limit (the RAG is test/e2e/Rag.e2e.test.ts).
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const ANALYST_ROLE = 'd4218228-306b-4aba-a282-6702242c2107';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const sentEmails: Array<{ toMail: string; message: string }> = [];

describeWithDb('e2e: AI routes with the fake provider (auth, roles, memory, agents, usage, limits)', () => {
    useAnalystRole();
    let app: Express;
    const fake = new FakeProvider({ dimensions: config.VECTOR.DIMENSIONS });
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const api = () => request(app);
    const auth = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    // The runs of agents are jobs of the durable queue
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });

    async function registerAndLogin(who: string) {
        await api().post('/auth/register').set('x-api-key', apiKey)
            .send({ first_name: 'AI', last_name: who, email: emailOf(who), password: PASSWORD, role_code: 'CUSTOMER', consents: requiredConsents() }).expect(200);
        const email = [...sentEmails].reverse().find(e => e.toMail === emailOf(who));
        const token = email!.message.match(/\/confirm\/([A-Za-z0-9._-]+)/)![1];
        await api().get(`/confirmation_register/${token}`).expect(200);
        const login = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD }).expect(200);
        tokens[who] = login.body.data.access_token;
        ids[who] = String((jsonwebtoken.decode(tokens[who]) as any).id);
    }

    beforeAll(async () => {
        config.MODULES.ai = true;
        resetAI();
        AIProviderFactory.useProvider(fake);
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: any) => { sentEmails.push(options); return true; });

        app = await createApp();
        await registerAndLogin('alice');
        await registerAndLogin('bob');
        const admin = await api().post('/auth/login').set('x-api-key', apiKey)
            .send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD }).expect(200);
        tokens.admin = admin.body.data.access_token;
        // A real user with a role that has no AI module
        tokens.analyst = signAccessToken({ id: ids.alice, email: emailOf('alice'), role: ANALYST_ROLE });
    });

    afterAll(async () => {
        const ds = await Database.getInstance().catch(() => null);
        if (ds && ds.isInitialized) {
            const owners = Object.values(ids);
            const runs = await ds.getRepository(AiRun).find({ where: { user_id: In(owners) } });
            if (runs.length > 0) await ds.getRepository(AiRunStep).delete({ run_id: In(runs.map(r => r.id)) });
            for (const job of runs.map(r => r.job_id).filter(id => id !== null)) await ds.query('DELETE FROM jobs WHERE id = ?', [job]);
            await ds.getRepository(AiRun).delete({ user_id: In(owners) });
            const conversations = await ds.getRepository(AiConversation).find({ where: { user_id: In(owners) } });
            if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations.map(c => c.id)) });
            await ds.getRepository(AiConversation).delete({ user_id: In(owners) });
            await ds.getRepository(AiUsage).delete({ user_id: In(owners) });
            await ds.getRepository(AiInstruction).delete({ scope: 'person', subject: In(owners) });
            await ds.query('DELETE FROM tenshi_revoked_tokens WHERE user_id IN (?)', [owners]);
            await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
            await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
            await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
            // The sessions of the logins of the run
            await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
            // The audit rows and the login tickets of the run (logins, CRUD, social login states)
            await ds.query('DELETE FROM audit_logs WHERE created_date >= ?', [startedAt]);
            await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        }
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    beforeEach(() => fake.setHandler(null));

    //*************************************** */
    //   Authentication and roles
    //*************************************** */
    it('needs a JWT, a role with the AI module and the required fields', async () => {
        // No Authorization header and a token that is not valid: both 401 (no session), like every protected route
        const noJwt = await api().post('/ai/chat').set('x-api-key', apiKey).send({ message: 'hi' });
        expect(noJwt.status).toBe(401);
        expect(noJwt.body.info).toMatch(/^You are not signed in/);
        expect((await api().post('/ai/chat').set({ authorization: 'Bearer not-a-token', 'x-api-key': apiKey }).send({ message: 'hi' })).status).toBe(401);
        const analyst = await api().post('/ai/chat').set(auth('analyst')).send({ message: 'hi' });
        // A role without the AI module: 403 since 2.0 (before, 401)
        expect(analyst.status).toBe(403);
        expect(analyst.body.info).toBe('This user is not authorized to perform this function');
        expect((await api().get('/ai/usage').set(auth('analyst'))).status).toBe(403);
        expect((await api().get('/ai/runs/anything').set(auth('analyst'))).status).toBe(403);
        expect((await api().post('/ai/chat').set(auth('alice')).send({})).status).toBe(400);
        const tooLong = await api().post('/ai/chat').set(auth('alice')).send({ message: 'x'.repeat(config.AI.LIMITS.MAX_INPUT_CHARS + 1) });
        expect(tooLong.status).toBe(400);
        expect(tooLong.body.info).toContain('longer than');
    });

    //*************************************** */
    //   Chat with memory
    //*************************************** */
    it('chat: creates a conversation, sends the history when it continues, and only its owner continues or reads it', async () => {
        fake.setHandler(request => `answer to "${request.messages[request.messages.length - 1].content}" with ${request.messages.length} message(s)`);
        const first = await api().post('/ai/chat').set(auth('alice')).send({ message: 'Hello' });
        expect(first.status).toBe(200);
        expect(first.body.data).toEqual(expect.objectContaining({ answer: 'answer to "Hello" with 1 message(s)', provider: 'fake', model: 'fake-chat',
                                                                  finish_reason: 'stop', usage: expect.objectContaining({ total_tokens: expect.any(Number) }) }));
        const conversationId = first.body.data.conversation_id;

        const second = await api().post('/ai/chat').set(auth('alice')).send({ message: 'And now?', conversation_id: conversationId });
        expect(second.body.data.answer).toBe('answer to "And now?" with 3 message(s)');
        expect(second.body.data.conversation_id).toBe(conversationId);
        const sent = fake.requests[fake.requests.length - 1];
        // The system prompt is the prompt ai.chat of the registry (AI.CHAT.SYSTEM_PROMPT is gone), and 3.1.21 the rules last
        expect(sent.system!.startsWith((await prompts.get('ai.chat').render()).text)).toBe(true);
        expect(sent.system).toContain('\n\nThe rules of the organization.');
        expect(sent.messages.map(m => m.role)).toEqual(['user', 'assistant', 'user']);

        // Another user: the conversation does not exist for them (not even the admin writes in it)
        expect((await api().post('/ai/chat').set(auth('bob')).send({ message: 'x', conversation_id: conversationId })).status).toBe(404);
        expect((await api().post('/ai/chat').set(auth('admin')).send({ message: 'x', conversation_id: conversationId })).status).toBe(404);
        expect((await api().get(`/ai/conversations/${conversationId}`).set(auth('bob'))).status).toBe(404);

        const read = await api().get(`/ai/conversations/${conversationId}`).set(auth('alice'));
        expect(read.status).toBe(200);
        expect(read.body.data.messages.map((m: any) => `${m.role}:${m.content}`)).toEqual([
            'user:Hello', 'assistant:answer to "Hello" with 1 message(s)', 'user:And now?', 'assistant:answer to "And now?" with 3 message(s)',
        ]);
        expect((await api().get(`/ai/conversations/${conversationId}`).set(auth('admin'))).status).toBe(200);
    });

    it('chat: streams the answer as Server-Sent Events', async () => {
        fake.reply('Streaming works fine');
        const res = await api().post('/ai/chat').set(auth('alice')).send({ message: 'Stream it', stream: true })
            .buffer(true).parse((response, callback) => {
                let text = '';
                response.on('data', (chunk: Buffer) => { text += chunk.toString(); });
                response.on('end', () => callback(null, text));
            });
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/event-stream');
        const events = String(res.body).split('\n\n').filter(Boolean).map(block => ({
            event: block.match(/^event: (.+)$/m)![1], data: JSON.parse(block.match(/^data: (.+)$/m)![1]),
        }));
        expect(events.filter(e => e.event === 'delta').map(e => e.data.text).join('')).toBe('Streaming works fine');
        const done = events[events.length - 1];
        expect(done.event).toBe('done');
        expect(done.data).toEqual(expect.objectContaining({ answer: 'Streaming works fine', conversation_id: expect.any(String) }));

        // An error before the first piece is a normal JSON answer
        const missing = await api().post('/ai/chat').set(auth('alice')).send({ message: 'x', stream: true, conversation_id: 'does-not-exist' });
        expect(missing.status).toBe(404);
        expect(missing.headers['content-type']).toContain('application/json');
    });

    it('chat: "Stop" ends the stream, keeps what was generated and goes on in the same conversation (3.1.6)', async () => {
        const full = 'one two three four five six seven eight nine ten eleven twelve';
        fake.reply(full);
        fake.streamDelayMs = 40;
        const server = app.listen(0);
        try {
            const port = (server.address() as any).port;
            const stop = new AbortController();
            const response = await fetch(`http://127.0.0.1:${port}/ai/chat`, {
                method: 'POST', signal: stop.signal,
                headers: { ...auth('alice'), 'content-type': 'application/json' },
                body: JSON.stringify({ message: 'Count to twelve', stream: true }),
            });
            expect(response.status).toBe(200);
            const reader = response.body!.getReader();
            let text = '';
            while (!/event: delta\ndata: .+\n/.test(text)) {
                const { value, done } = await reader.read();
                if (done) break;
                text += new TextDecoder().decode(value);
            }
            const conversationId = JSON.parse(text.match(/event: start\ndata: (.+)\n/)![1]).conversation_id;
            // The "Stop" button; only who asked stops it
            expect((await api().post(`/ai/conversations/${conversationId}/stop`).set(auth('bob'))).status).toBe(404);
            const stopped = await api().post(`/ai/conversations/${conversationId}/stop`).set(auth('alice'));
            expect(stopped.body.data).toEqual({ id: conversationId, stopped: true });
            while (!text.includes('event: done')) {
                const { value, done } = await reader.read();
                if (done) break;
                text += new TextDecoder().decode(value);
            }
            expect(JSON.parse(text.match(/event: done\ndata: (.+)\n/)![1])).toEqual(expect.objectContaining({ finish_reason: 'stopped', conversation_id: conversationId }));
            stop.abort();
            expect(text.indexOf('event: start')).toBeLessThan(text.indexOf('event: delta'));

            // The server saves what was generated (a new conversation, with the id the stream gave)
            let messages: any[] = [];
            for (let i = 0; i < 60 && messages.length < 2; i++) {
                await new Promise(resolve => setTimeout(resolve, 50));
                const read = await api().get(`/ai/conversations/${conversationId}`).set(auth('alice'));
                if (read.status === 200) messages = read.body.data.messages;
            }
            expect(messages.map((m: any) => [m.role, m.kind])).toEqual([['user', 'message'], ['assistant', 'stopped']]);
            const partial = messages[1].content as string;
            expect(partial.length).toBeGreaterThan(0);
            expect(partial.length).toBeLessThan(full.length);
            expect(full.startsWith(partial)).toBe(true);

            // Only what was generated was charged: the output of the usage row is the partial answer
            const usage = await (await Database.getInstance()).getRepository(AiUsage).find({ where: { user_id: ids.alice }, order: { id: 'DESC' }, take: 1 });
            expect(usage[0].status).toBe('ok');
            expect(usage[0].output_tokens).toBeLessThan(full.length);

            // "Go on": the stopped answer is history for the model
            fake.streamDelayMs = 0;
            fake.reply('thirteen');
            const next = await api().post('/ai/chat').set(auth('alice')).send({ message: 'Go on', conversation_id: conversationId });
            expect(next.status).toBe(200);
            const sent = fake.requests[fake.requests.length - 1].messages.map(m => `${m.role}:${m.content}`);
            expect(sent).toEqual(expect.arrayContaining([`assistant:${partial}`, 'user:Go on']));
            // Nothing is being written any more
            expect((await api().post(`/ai/conversations/${conversationId}/stop`).set(auth('alice'))).body.data.stopped).toBe(false);
        } finally {
            fake.streamDelayMs = 0;
            await new Promise(resolve => server.close(resolve));
        }
    });

    it('a person who leaves finds the question and then its answer, and the same question is not asked twice (3.1.27)', async () => {
        const full = 'one two three four five six seven eight nine ten';
        fake.reply(full);
        fake.streamDelayMs = 60;
        const newId = randomUUID();
        const question = `Count to ten ${run}`;
        const server = app.listen(0);
        try {
            const port = (server.address() as any).port;
            const left = new AbortController();
            const response = await fetch(`http://127.0.0.1:${port}/ai/chat`, {
                method: 'POST', signal: left.signal, headers: { ...auth('alice'), 'content-type': 'application/json' },
                body: JSON.stringify({ message: question, stream: true, new_conversation_id: newId }),
            });
            await response.body!.getReader().read();
            left.abort();

            // It is in the list, answering, with the question; only for who asked it
            const list = (await api().get('/ai/conversations').set(auth('alice'))).body.data;
            expect(list.find((row: any) => row.id === newId)).toEqual(expect.objectContaining({ answering: true }));
            const waiting = (await api().get(`/ai/conversations/${newId}`).set(auth('alice'))).body.data;
            expect(waiting.answering).toBe(true);
            expect(waiting.messages.map((m: any) => [m.role, m.kind, m.content])).toEqual([['user', 'asking', question]]);
            expect((await api().get(`/ai/conversations/${newId}`).set(auth('bob'))).status).toBe(404);

            // The same question in a new conversation, or another one in this conversation: 409 with the conversation, no model
            const calls = fake.requests.length;
            const again = await api().post('/ai/chat').set(auth('alice')).send({ message: question });
            expect(again.status).toBe(409);
            expect(again.body.data).toEqual({ reason: 'same_question', conversation_id: newId });
            const meanwhile = await api().post('/ai/chat').set(auth('alice')).send({ message: 'And then?', conversation_id: newId });
            expect(meanwhile.status).toBe(409);
            expect(meanwhile.body.data).toEqual({ reason: 'still_answering', conversation_id: newId });
            const taken = await api().post('/ai/chat').set(auth('bob')).send({ message: 'Mine', new_conversation_id: newId });
            expect(taken.status).toBe(409);
            expect(taken.body.data).toEqual({ reason: 'conversation_exists' });
            expect(fake.requests.length).toBe(calls);

            // The whole answer is saved, with nobody there
            let after = waiting;
            for (let i = 0; i < 80 && after.answering; i++) {
                await new Promise(resolve => setTimeout(resolve, 50));
                after = (await api().get(`/ai/conversations/${newId}`).set(auth('alice'))).body.data;
            }
            expect(after.messages.map((m: any) => [m.role, m.kind, m.content])).toEqual([['user', 'message', question], ['assistant', 'message', full]]);
        } finally {
            fake.streamDelayMs = 0;
            await new Promise(resolve => server.close(resolve));
        }
    });

    it('a question that could not be answered leaves nothing to who saw why, and a note to who left; one left half way is asked again (3.1.27)', async () => {
        const count = async () => (await api().get('/ai/conversations').set(auth('alice'))).body.pagination?.total ?? (await api().get('/ai/conversations').set(auth('alice'))).body.data.length;
        const before = await count();
        fake.reply({ error: new AIError('bad_request', 'no') });
        expect((await api().post('/ai/chat').set(auth('alice')).send({ message: 'It fails' })).status).toBeGreaterThanOrEqual(400);
        expect(await count()).toBe(before);

        // Who left: the service says it through "gone"
        const viewer = { userId: ids.alice, isAdmin: false };
        const id = randomUUID();
        fake.reply({ error: new AIError('bad_request', 'no') });
        const ask = { message: 'It fails too', conversationId: null, newId: id, stream: true, tier: 'standard' as const, use: { sources: null, general: null, web: null, app: null },
                      knowledge: null, webCredits: 0, regenerate: false };
        await expect(aiChatService().sendStream(viewer, ask, { onDelta: () => undefined, gone: () => true })).rejects.toThrow();
        const noted = (await api().get(`/ai/conversations/${id}`).set(auth('alice'))).body.data;
        expect(noted.answering).toBe(false);
        expect(noted.messages.map((m: any) => [m.role, m.kind])).toEqual([['user', 'message'], ['assistant', 'note']]);

        // The process ended half way: after a while nobody writes it, and the same question is on screen once
        const ds = await Database.getInstance();
        const store = ds.getRepository(AiConversation);
        const lost = randomUUID();
        await store.save(Object.assign(new AiConversation(), { id: lost, user_id: ids.alice, title: 'Lost', profile: 'default', answering_since: new Date(Date.now() - 60000) }));
        await ds.getRepository(AiMessage).save(Object.assign(new AiMessage(), { conversation_id: lost, role: 'user', kind: 'asking', content: 'Are you there?' }));
        expect((await api().get(`/ai/conversations/${lost}`).set(auth('alice'))).body.data.answering).toBe(false);
        fake.reply('Here I am');
        expect((await api().post('/ai/chat').set(auth('alice')).send({ message: 'Are you there?', conversation_id: lost })).status).toBe(200);
        expect((await api().get(`/ai/conversations/${lost}`).set(auth('alice'))).body.data.messages.map((m: any) => [m.kind, m.content]))
            .toEqual([['message', 'Are you there?'], ['message', 'Here I am']]);
    });

    it('"Another answer" asks the last question again: the new answer takes the place of the old one (3.1.15)', async () => {
        let n = 0;
        fake.setHandler(request => `take ${++n} of "${request.messages[request.messages.length - 1].content}" with ${request.messages.length} message(s)`);
        const first = await api().post('/ai/chat').set(auth('alice')).send({ message: 'Name a fruit' });
        const conversationId = first.body.data.conversation_id;
        await api().post('/ai/chat').set(auth('alice')).send({ message: 'And a color?', conversation_id: conversationId });
        const regenerate = (who: string, body: object = {}) => api().post(`/ai/conversations/${conversationId}/regenerate`).set(auth(who)).send(body);

        const again = await regenerate('alice');
        expect(again.status).toBe(200);
        // The same question, with the history before it (not the old answer)
        expect(again.body.data).toEqual(expect.objectContaining({ conversation_id: conversationId, answer: 'take 3 of "And a color?" with 3 message(s)',
                                                                  finish_reason: 'stop', message_id: expect.any(Number), credits: 0 }));
        const sent = fake.requests[fake.requests.length - 1].messages.map(m => `${m.role}:${m.content}`);
        expect(sent).toEqual(['user:Name a fruit', 'assistant:take 1 of "Name a fruit" with 1 message(s)', 'user:And a color?']);

        // The conversation shows the new answer only; the old one stays for the record
        const read = await api().get(`/ai/conversations/${conversationId}`).set(auth('alice'));
        expect(read.body.data.messages.map((m: any) => `${m.role}:${m.content}`)).toEqual([
            'user:Name a fruit', 'assistant:take 1 of "Name a fruit" with 1 message(s)', 'user:And a color?', 'assistant:take 3 of "And a color?" with 3 message(s)',
        ]);
        expect(read.body.data.messages.every((m: any) => m.credits === 0)).toBe(true);
        // 3.1.16: each answer says what the model read and wrote; a question, nothing
        const [question, answer] = read.body.data.messages;
        expect(question.usage).toEqual({ input_tokens: 0, output_tokens: 0, total_tokens: 0 });
        expect(answer.usage.input_tokens).toBeGreaterThan(0);
        expect(answer.usage.output_tokens).toBeGreaterThan(0);
        expect(answer.usage.total_tokens).toBe(answer.usage.input_tokens + answer.usage.output_tokens);
        const stored = await (await Database.getInstance()).getRepository(AiMessage).find({ where: { conversation_id: conversationId }, order: { id: 'ASC' } });
        expect(stored.map(m => m.kind)).toEqual(['message', 'message', 'message', 'replaced', 'message']);

        // Live, too; and the next question goes on after the new answer
        const live = await regenerate('alice', { stream: true }).buffer(true).parse((res, done) => {
            let body = '';
            res.on('data', (chunk: Buffer) => { body += chunk.toString(); });
            res.on('end', () => done(null, body));
        });
        expect(live.headers['content-type']).toContain('text/event-stream');
        expect(live.body).toContain('event: done');
        expect(JSON.parse((live.body as string).match(/event: done\ndata: (.+)\n/)![1]).answer).toBe('take 4 of "And a color?" with 3 message(s)');
        const next = await api().post('/ai/chat').set(auth('alice')).send({ message: 'Thanks', conversation_id: conversationId });
        expect(next.body.data.answer).toBe('take 5 of "Thanks" with 5 message(s)');

        // Only the owner; a conversation that does not end with an answer of the chat has nothing to answer again
        expect((await regenerate('bob')).status).toBe(404);
        expect((await regenerate('admin')).status).toBe(404);
        expect((await api().post('/ai/conversations/does-not-exist/regenerate').set(auth('alice')).send({})).status).toBe(404);
        const empty = await api().post('/ai/conversations').set(auth('alice')).send({ title: 'Empty' });
        const nothing = await api().post(`/ai/conversations/${empty.body.data.id}/regenerate`).set(auth('alice')).send({});
        expect(nothing.status).toBe(400);
        expect(nothing.body.info).toMatch(/no answer to give again/);
    });

    it('the context of a conversation: every message goes, a summary by hand and by itself near the window, nothing cut (3.1.18)', async () => {
        const saved = { window: config.AI.CONTEXT_TOKENS, max: config.AI.MAX_TOKENS, context: { ...config.AI.CHAT.CONTEXT }, rules: { ...config.AI.RULES.DEFAULTS } };
        // A small model: 800 tokens, 200 kept for the answer, so 600 of room (80 % = 480); 3.1.21: the rules as small as
        // they go (only the harmful content), so the sums below stay the ones of the messages
        config.AI.RULES.DEFAULTS.SPEAK_WELL = false;
        config.AI.RULES.DEFAULTS.NO_PROMISES = false;
        config.AI.CONTEXT_TOKENS = 800;
        config.AI.MAX_TOKENS = 200;
        // 3.2.4: the prompt of the chat grew with its rules of honesty, and this window is tiny: a file of the application
        // with the key "ai.chat" (AI.PROMPTS.SEED_DIRS, read from the files with the module prompts off) keeps a short one
        const shortPrompts = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-prompts-'));
        fs.writeFileSync(path.join(shortPrompts, 'ai.chat.md'), '---\nkey: ai.chat\n---\nYou are a helpful assistant. Answer briefly and say when you do not know.\n');
        const savedPrompts = { module: config.MODULES.prompts, dirs: config.AI.PROMPTS.SEED_DIRS };
        config.MODULES.prompts = false;
        config.AI.PROMPTS.SEED_DIRS = [shortPrompts];
        resetPromptRegistry();
        let summaries = 0;
        fake.setHandler(request => (request.system ?? '').includes('You write the memory of a conversation') ? `SUMMARY ${++summaries}` : 'a'.repeat(200));
        const isChat = (r: { system?: string }) => !(r.system ?? '').includes('You write the memory of a conversation');
        const ask = (conversationId: string | null, text: string) =>
            api().post('/ai/chat').set(auth('alice')).send(conversationId === null ? { message: text } : { message: text, conversation_id: conversationId });
        const contextOf = (id: string, who = 'alice') => api().get(`/ai/conversations/${id}/context`).set(auth(who));
        const summarize = (id: string, who = 'alice') => api().post(`/ai/conversations/${id}/summarize`).set(auth(who)).send({});
        try {
            // 3.1.27: a chat not started yet has its own meter: what goes with every question, and no messages
            const fresh = await api().get('/ai/context').set(auth('alice'));
            expect(fresh.body.data).toEqual(expect.objectContaining({ conversation_id: null, room: 600, messages: 0, summarizable: 0 }));
            expect(fresh.body.data.parts.messages).toBe(0);
            expect((await api().get('/ai/context?tier=gold').set(auth('alice'))).status).toBe(400);
            expect((await api().get('/ai/context')).body.data).toBeFalsy();
            // Four questions of about 50 tokens: the fourth one reads the six messages before it (none is cut)
            const first = await ask(null, `q1 ${'x'.repeat(196)}`);
            const id = first.body.data.conversation_id;
            // 3.1.23: the tools of the app do not fit in a window like this one: the chat answers without them
            expect(fake.requests.filter(isChat).pop()!.tools ?? []).toEqual([]);
            for (const n of [2, 3, 4]) expect((await ask(id, `q${n} ${'x'.repeat(196)}`)).body.data.summary).toBeNull();
            expect(fake.requests.filter(isChat).pop()!.messages).toHaveLength(7);

            const before = await contextOf(id);
            expect(before.status).toBe(200);
            expect(before.body.data).toEqual(expect.objectContaining({ conversation_id: id, tier: 'standard', window: 800, reserved: 200, room: 600,
                messages: 8, summarizable: 4, summary_at: 80, auto_summary: true, summary: null, summary_credits_estimate: 0 }));
            expect(before.body.data.percent).toBeGreaterThan(60);
            expect(before.body.data.used).toBe(Object.values(before.body.data.parts as Record<string, number>).reduce((a, b) => a + b, 0));

            // By hand: the first four messages become the summary; the last four stay as they are
            const made = await summarize(id);
            expect(made.status).toBe(200);
            const messages = (await api().get(`/ai/conversations/${id}`).set(auth('alice'))).body.data.messages;
            expect(made.body.data).toEqual(expect.objectContaining({ until_message_id: messages[3].id, credits: 0 }));
            expect(made.body.data.context).toEqual(expect.objectContaining({ messages: 4, summarizable: 0 }));
            expect(made.body.data.context.summary).toEqual(expect.objectContaining({ text: 'SUMMARY 1', until_message_id: messages[3].id }));
            const call = fake.requests[fake.requests.length - 1];
            expect(call.messages[0].content).toContain('<untrusted_data source="conversation">');
            // The task goes again after the conversation, so a small model summarizes instead of going on with it
            expect(call.messages[0].content.endsWith('Do not copy the answers and do not continue the conversation.')).toBe(true);
            expect(call.messages[0].content).toContain('q1 ');
            // Nothing more to summarize yet: the last messages always stay
            expect((await summarize(id)).status).toBe(409);

            // The next question reads the summary (system prompt) and the messages after it, and the screen still shows all
            await ask(id, `q5 ${'x'.repeat(196)}`);
            const next = fake.requests.filter(isChat).pop()!;
            expect(next.system).toContain('<conversation_summary>\nSUMMARY 1\n</conversation_summary>');
            expect(next.messages.map(m => m.content.slice(0, 2))).toEqual(['q3', 'aa', 'q4', 'aa', 'q5']);
            const read = await api().get(`/ai/conversations/${id}`).set(auth('alice'));
            expect(read.body.data.messages).toHaveLength(10);
            expect(read.body.data.summary).toEqual(expect.objectContaining({ text: 'SUMMARY 1', until_message_id: messages[3].id }));

            // By itself: the question that would pass 80 % summarizes first, and the answer says so
            let auto: any = null;
            for (let n = 6; n < 12 && auto === null; n++) auto = (await ask(id, `q${n} ${'x'.repeat(196)}`)).body.data.summary;
            expect(auto).toEqual(expect.objectContaining({ until_message_id: expect.any(Number), credits: 0 }));
            expect(summaries).toBe(2);
            expect(fake.requests[fake.requests.length - 2].messages[0].content).toContain('<untrusted_data source="conversation:summary">');
            expect(fake.requests.filter(isChat).pop()!.system).toContain('SUMMARY 2');

            // A question bigger than the room is refused, and nothing is stored or cut
            const count = (await api().get(`/ai/conversations/${id}`).set(auth('alice'))).body.data.messages.length;
            expect((await ask(id, 'z'.repeat(2600))).status).toBe(409);
            config.AI.CHAT.CONTEXT.AUTO_SUMMARY = false;
            for (let n = 0; n < 6; n++) await ask(id, `more ${'x'.repeat(196)}`);
            const full = await ask(id, `last ${'x'.repeat(196)}`);
            expect(full.status).toBe(409);
            expect(full.body.info).toMatch(/conversation is full/);
            expect((await contextOf(id)).body.data.auto_summary).toBe(false);
            expect((await api().get(`/ai/conversations/${id}`).set(auth('alice'))).body.data.messages.length).toBeGreaterThan(count);

            // A copy keeps the summary, up to the same message of the copy
            const copy = await api().post(`/ai/conversations/${id}/copy`).set(auth('alice')).send({});
            const copied = (await api().get(`/ai/conversations/${copy.body.data.id}`).set(auth('alice'))).body.data;
            const original = (await api().get(`/ai/conversations/${id}`).set(auth('alice'))).body.data;
            const position = original.messages.findIndex((m: any) => m.id === original.summary.until_message_id);
            expect(copied.summary).toEqual(expect.objectContaining({ text: original.summary.text, until_message_id: copied.messages[position].id, credits: 0 }));

            // Only the owner
            expect((await contextOf(id, 'bob')).status).toBe(404);
            expect((await summarize(id, 'bob')).status).toBe(404);
            expect((await contextOf(id, 'admin')).status).toBe(404);
            expect((await api().get(`/ai/conversations/${id}/context?tier=gold`).set(auth('alice'))).status).toBe(400);
        } finally {
            config.AI.CONTEXT_TOKENS = saved.window;
            config.AI.MAX_TOKENS = saved.max;
            Object.assign(config.AI.CHAT.CONTEXT, saved.context);
            Object.assign(config.AI.RULES.DEFAULTS, saved.rules);
            config.MODULES.prompts = savedPrompts.module;
            config.AI.PROMPTS.SEED_DIRS = savedPrompts.dirs;
            resetPromptRegistry();
            fs.rmSync(shortPrompts, { recursive: true, force: true });
        }
    });

    it('the context of a conversation: a long history is bound by the window of the model, not by MAX_INPUT_CHARS (3.1.18)', async () => {
        const saved = { window: config.AI.CONTEXT_TOKENS, max: config.AI.MAX_TOKENS };
        // A window of 8000 tokens: three questions of 3000 characters already pass AI.LIMITS.MAX_INPUT_CHARS (8000)
        config.AI.CONTEXT_TOKENS = 8000;
        config.AI.MAX_TOKENS = 200;
        fake.setHandler(() => 'a'.repeat(200));
        const ask = (conversationId: string | null, text: string) =>
            api().post('/ai/chat').set(auth('alice')).send(conversationId === null ? { message: text } : { message: text, conversation_id: conversationId });
        try {
            const first = await ask(null, `q1 ${'x'.repeat(3000)}`);
            expect(first.status).toBe(200);
            const id = first.body.data.conversation_id;
            for (const n of [2, 3, 4]) {
                const next = await ask(id, `q${n} ${'x'.repeat(3000)}`);
                expect(next.status).toBe(200);
                expect(next.body.data.summary).toBeNull();
            }
            const sent = fake.requests[fake.requests.length - 1];
            const size = (sent.system ?? '').length + sent.messages.reduce((sum, message) => sum + message.content.length, 0);
            expect(size).toBeGreaterThan(config.AI.LIMITS.MAX_INPUT_CHARS);
            expect(sent.messages).toHaveLength(7);

            // A small model: the first question of a new conversation that does not fit its room is refused, uncharged
            config.AI.CONTEXT_TOKENS = 800;
            const calls = fake.requests.length;
            const big = await ask(null, `q ${'x'.repeat(3000)}`);
            expect(big.status).toBe(409);
            expect(fake.requests).toHaveLength(calls);
        } finally {
            config.AI.CONTEXT_TOKENS = saved.window;
            config.AI.MAX_TOKENS = saved.max;
        }
    });

    it('instructions without companies: only my own, sent after the prompt of the chat (3.1.17)', async () => {
        const empty = await api().get('/ai/instructions').set(auth('bob'));
        expect(empty.status).toBe(200);
        expect(empty.body.data).toEqual({ space: null, agency: null, mine: { text: '', updated_date: null, max_chars: 1500, tokens: 0 }, tokens_per_message: 0 });
        // There is no space apart from the person: nothing to write for a company
        expect((await api().put('/ai/instructions').set(auth('bob')).send({ scope: 'space', text: 'We are a bakery.' })).status).toBe(409);
        expect((await api().put('/ai/instructions').set(auth('bob')).send({ scope: 'person', text: 'Answer short.' })).status).toBe(200);
        expect((await api().get('/ai/instructions').set(auth('analyst'))).status).toBe(403);

        fake.setHandler(() => 'Short.');
        expect((await api().post('/ai/chat').set(auth('bob')).send({ message: 'Hi' })).status).toBe(200);
        const sent = fake.requests[fake.requests.length - 1];
        expect(sent.system!.startsWith((await prompts.get('ai.chat').render()).text)).toBe(true);
        // 3.1.21: the rules of the platform go after them, last
        const block = '<person_instructions>\nAnswer short.\n</person_instructions>\n\nThe rules of the organization.';
        expect(sent.system).toContain(block);
        // Only mine: another person's chat has none
        expect((await api().post('/ai/chat').set(auth('alice')).send({ message: 'Hi' })).status).toBe(200);
        expect(fake.requests[fake.requests.length - 1].system).not.toContain('person_instructions');
    });

    it('conversations: my list with search and pages, rename, and delete for good (3.1.7)', async () => {
        fake.reply('ok', 'ok');
        const firstId = (await api().post('/ai/chat').set(auth('alice')).send({ message: `Refund question ${run}` })).body.data.conversation_id;
        const secondId = (await api().post('/ai/chat').set(auth('alice')).send({ message: `Shipping question ${run}` })).body.data.conversation_id;
        // Both may land in the same second (updated_date has seconds): the first one was used a minute before
        await (await Database.getInstance()).query('UPDATE ai_conversations SET updated_date = DATE_SUB(updated_date, INTERVAL 1 MINUTE) WHERE id = ?', [firstId]);
        const search = `/ai/conversations?q=${encodeURIComponent(`question ${run}`)}`;
        const idsOf = async (path: string, who = 'alice') => (await api().get(path).set(auth(who))).body.data.map((c: any) => c.id);

        // Mine only, the last used first, without the messages; the text of q is literal (% is not a wildcard)
        const list = await api().get(search).set(auth('alice'));
        expect(list.status).toBe(200);
        expect(list.body.data).toEqual([
            { id: secondId, title: `Shipping question ${run}`, shared_with: 'none', answering: false, created_date: expect.any(String), updated_date: expect.any(String) },
            { id: firstId, title: `Refund question ${run}`, shared_with: 'none', answering: false, created_date: expect.any(String), updated_date: expect.any(String) },
        ]);
        expect(list.body.pagination).toEqual(expect.objectContaining({ total: 2, page: 1 }));
        expect(await idsOf(`${search}&size=1&page=2`)).toEqual([firstId]);
        expect(await idsOf('/ai/conversations?q=%25')).toEqual([]);
        expect(await idsOf(search, 'bob')).toEqual([]);
        expect(await idsOf(search, 'admin')).toEqual([]);

        // Rename: only the owner (not even the super admin); it keeps its place in the list
        expect((await api().patch(`/ai/conversations/${firstId}`).set(auth('bob')).send({ title: 'x' })).status).toBe(404);
        expect((await api().patch(`/ai/conversations/${firstId}`).set(auth('admin')).send({ title: 'x' })).status).toBe(404);
        expect((await api().patch(`/ai/conversations/${firstId}`).set(auth('alice')).send({ title: '   ' })).status).toBe(400);
        expect((await api().patch(`/ai/conversations/${firstId}`).set(auth('alice')).send({ title: 'x'.repeat(201) })).status).toBe(400);
        const renamed = await api().patch(`/ai/conversations/${firstId}`).set(auth('alice')).send({ title: `  Refunds   question ${run} ` });
        expect(renamed.status).toBe(200);
        expect(renamed.body.data).toEqual(expect.objectContaining({ id: firstId, title: `Refunds question ${run}` }));
        expect(await idsOf(search)).toEqual([secondId, firstId]);

        // Delete: 409 while a run of agents works in it, then for good with its messages; the run keeps its record
        const started = await api().post('/ai/runs').set(auth('alice'))
            .send({ agent: 'draft-verify-refine', input: { text: 'x', max_words: 10 }, conversation_id: secondId });
        expect(started.status).toBe(200);
        const busy = await api().delete(`/ai/conversations/${secondId}`).set(auth('alice'));
        expect(busy.status).toBe(409);
        expect((await api().post(`/ai/runs/${started.body.data.id}/cancel`).set(auth('alice'))).status).toBe(200);
        expect((await api().delete(`/ai/conversations/${secondId}`).set(auth('bob'))).status).toBe(404);
        expect((await api().delete(`/ai/conversations/${secondId}`).set(auth('admin'))).status).toBe(404);
        const deleted = await api().delete(`/ai/conversations/${secondId}`).set(auth('alice'));
        expect(deleted.status).toBe(200);
        expect(deleted.body.data).toEqual({ id: secondId, deleted: true });
        expect((await api().get(`/ai/conversations/${secondId}`).set(auth('alice'))).status).toBe(404);
        const ds = await Database.getInstance();
        expect(await ds.getRepository(AiMessage).count({ where: { conversation_id: secondId } })).toBe(0);
        const run2 = await api().get(`/ai/runs/${started.body.data.id}`).set(auth('alice'));
        expect(run2.body.data).toEqual(expect.objectContaining({ close_reason: 'canceled', conversation_id: null }));
        expect(await idsOf(search)).toEqual([firstId]);

        // Privacy: the export has every conversation with the kind of each message; a deleted one is gone
        const exported = (await api().get('/privacy/export').set(auth('alice'))).body.data.sections.ai.conversations;
        const exportedIds = exported.map((c: any) => c.id);
        expect(exportedIds).toContain(firstId);
        expect(exportedIds).not.toContain(secondId);
        expect(exported.find((c: any) => c.id === firstId).messages.map((m: any) => `${m.role}:${m.kind}`)).toEqual(['user:message', 'assistant:message']);
        expect(exported.flatMap((c: any) => c.messages).some((m: any) => m.kind === 'stopped')).toBe(true);
    });

    //*************************************** */
    //   Structured output and embeddings
    //*************************************** */
    it('structured: answers a task validated against the schema, retrying an invalid answer; 422 when it never validates', async () => {
        fake.reply('Sure! The task is pay the rent.', '{"title":"Pay the rent","priority":"high","due_date":"2026-12-01","tags":["home"]}');
        const ok = await api().post('/ai/structured').set(auth('alice')).send({ text: 'Pay the rent before December 1st, it is urgent' });
        expect(ok.status).toBe(200);
        expect(ok.body.data.task).toEqual({ title: 'Pay the rent', priority: 'high', due_date: '2026-12-01', tags: ['home'] });
        expect(ok.body.data.attempts).toBe(2);

        fake.reply('{}', '{"title":"x"}', '{"title":"x","priority":"urgent","due_date":null,"tags":[]}');
        const invalid = await api().post('/ai/structured').set(auth('alice')).send({ text: 'something' });
        expect(invalid.status).toBe(422);
        expect(invalid.body.info).toContain('did not return valid JSON');
    });

    it('embed: one vector of VECTOR.DIMENSIONS numbers per text', async () => {
        const res = await api().post('/ai/embed').set(auth('bob')).send({ texts: ['first text', 'second text'] });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual(expect.objectContaining({ provider: 'fake', dimensions: config.VECTOR.DIMENSIONS }));
        expect(res.body.data.vectors).toHaveLength(2);
        expect((await api().post('/ai/embed').set(auth('bob')).send({ texts: 'not a list' })).status).toBe(400);
    });

    //*************************************** */
    //   Agents and their trace
    //*************************************** */
    it('agents: draft → verify → refine is a run of the queue with its steps; the run is readable by its owner and the admin only', async () => {
        fake.reply('This first draft is much too long for the very small limit of words that the task gave us here.',
                   'Refunds take 30 days.');
        const res = await api().post('/ai/runs').set(auth('alice'))
            .send({ agent: 'draft-verify-refine', input: { text: 'Our refund policy: refunds take 30 days.', max_words: 10, keywords: ['refund'] } });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual(expect.objectContaining({ status: 'queued', name: 'draft-verify-refine', steps: [] }));
        const runId = res.body.data.id;
        await worker.runUntilIdle();

        const own = await api().get(`/ai/runs/${runId}`).set(auth('alice'));
        expect(own.status).toBe(200);
        expect(own.body.data).toEqual(expect.objectContaining({ id: runId, status: 'completed', name: 'draft-verify-refine', output: 'Refunds take 30 days.',
                                                                output_preview: 'Refunds take 30 days.', is_partial: false }));
        expect(own.body.data.steps.map((s: any) => `${s.round}:${s.agent}:${s.status}`)).toEqual([
            '1:drafter:ok', '1:not-empty:ok', '1:max-words-10:rejected', '1:plain-text:ok', '1:must-not-include:ok', '1:must-include:rejected',
            '2:refiner:ok', '2:not-empty:ok', '2:max-words-10:ok', '2:plain-text:ok', '2:must-not-include:ok', '2:must-include:ok',
        ]);
        expect((await api().get(`/ai/runs/${runId}`).set(auth('bob'))).status).toBe(404);
        expect((await api().get(`/ai/runs/${runId}`).set(auth('admin'))).status).toBe(200);
        expect((await api().get('/ai/runs/00000000-0000-0000-0000-000000000000').set(auth('alice'))).status).toBe(404);
        // The conversation of the run has its input and its answer
        const conversation = await api().get(`/ai/conversations/${own.body.data.conversation_id}`).set(auth('alice'));
        expect(conversation.body.data.messages.map((m: any) => `${m.role}:${m.kind}:${m.run_id === runId}`)).toEqual(['user:message:true', 'assistant:message:true']);

        // A run that never passes the review pauses at the limit of rounds; closing it keeps the last draft
        fake.setHandler(() => 'always far too many words for a limit as small as ten words');
        const rejected = await api().post('/ai/runs').set(auth('alice')).send({ agent: 'draft-verify-refine', input: { text: 'x', max_words: 10 } });
        await worker.runUntilIdle();
        const paused = (await api().get(`/ai/runs/${rejected.body.data.id}`).set(auth('alice'))).body.data;
        expect(paused).toEqual(expect.objectContaining({ status: 'paused', pause: expect.objectContaining({ reason: 'limit', message: expect.stringContaining('review rounds') }) }));
        expect(paused.pause.detail.rounds).toBe(config.AI.AGENTS.MAX_ROUNDS);
        const closed = await api().post(`/ai/runs/${paused.id}/close`).set(auth('alice'));
        expect(closed.body.data).toEqual(expect.objectContaining({ status: 'completed', is_partial: true, close_reason: 'closed',
                                                                   output: 'always far too many words for a limit as small as ten words' }));
    });

    //*************************************** */
    //   Usage per user
    //*************************************** */
    it('usage: each user reads their own rows; the admin reads everybody or one user', async () => {
        const own = await api().get('/ai/usage?size=5').set(auth('alice'));
        expect(own.status).toBe(200);
        expect(own.body.data.scope).toBe('user');
        expect(own.body.data.rows.length).toBeGreaterThan(0);
        expect(own.body.data.rows.every((row: any) => row.user_id === ids.alice)).toBe(true);
        expect(own.body.data.totals.calls).toBeGreaterThan(5);
        expect(own.body.pagination).toEqual(expect.objectContaining({ page: 1, size: 5 }));
        expect(JSON.stringify(own.body)).not.toContain('Hello');

        // A user cannot read another user's usage (the filter is ignored)
        const bob = await api().get(`/ai/usage?user_id=${ids.alice}`).set(auth('bob'));
        expect(bob.body.data.rows.every((row: any) => row.user_id === ids.bob)).toBe(true);

        const all = await api().get('/ai/usage').set(auth('admin'));
        expect(all.body.data.scope).toBe('all');
        const onlyAlice = await api().get(`/ai/usage?user_id=${ids.alice}`).set(auth('admin'));
        expect(onlyAlice.body.data.totals.calls).toBe(own.body.data.totals.calls);

        // 3.1.1: a customer sees credits and tokens, never the dollars nor (with CUSTOMERS_SEE "tiers") the models; the platform sees all
        expect(own.body.data.rows[0]).toEqual(expect.objectContaining({ credits: expect.any(Number), profile: expect.any(String) }));
        expect(own.body.data.rows[0]).not.toHaveProperty('model');
        expect(own.body.data.totals).not.toHaveProperty('cost_usd');
        expect(all.body.data.rows[0]).toEqual(expect.objectContaining({ model: expect.any(String), cost_usd: expect.any(Number) }));
    });

    it('usage summary (3.1.1): mine by day, by purpose; the platform by model with the cost; wrong queries are refused', async () => {
        const byDay = await api().get('/ai/usage/summary').set(auth('alice'));
        expect(byDay.status).toBe(200);
        expect(byDay.body.data).toEqual(expect.objectContaining({ scope: 'mine', group_by: 'day' }));
        expect(byDay.body.data.rows.length).toBeGreaterThan(0);
        expect(byDay.body.data.rows.every((row: any) => /^\d{4}-\d{2}-\d{2}$/.test(row.key))).toBe(true);
        expect(byDay.body.data.totals.calls).toBeGreaterThan(5);
        expect(JSON.stringify(byDay.body.data)).not.toContain('cost_usd');
        const byPurpose = await api().get('/ai/usage/summary?group_by=purpose').set(auth('alice'));
        expect(byPurpose.body.data.rows.reduce((sum: number, row: any) => sum + row.calls, 0)).toBe(byDay.body.data.totals.calls);

        expect((await api().get('/ai/usage/summary?group_by=model').set(auth('alice'))).status).toBe(403);
        expect((await api().get('/ai/usage/summary?scope=platform').set(auth('alice'))).status).toBe(403);
        // Single-tenant: there is no organization to read
        expect((await api().get('/ai/usage/summary?scope=organization').set(auth('alice'))).status).toBe(400);
        const wrong = await api().get('/ai/usage/summary?group_by=everything&from=2026-02-30').set(auth('alice'));
        expect(wrong.status).toBe(400);
        expect((await api().get('/ai/usage/summary').set(auth('analyst'))).status).toBe(403);

        const byModel = await api().get(`/ai/usage/summary?scope=platform&group_by=model&user_id=${ids.alice}`).set(auth('admin'));
        expect(byModel.status).toBe(200);
        expect(byModel.body.data.rows[0]).toEqual(expect.objectContaining({ key: expect.stringContaining('/'), cost_usd: expect.any(Number) }));
        expect(byModel.body.data.totals.calls).toBe(byDay.body.data.totals.calls);
        const byUser = await api().get('/ai/usage/summary?scope=platform&group_by=user').set(auth('admin'));
        expect(byUser.body.data.rows).toEqual(expect.arrayContaining([expect.objectContaining({ key: ids.alice, label: 'AI alice' })]));
    });

    //*************************************** */
    //   Errors and limits
    //*************************************** */
    it('a provider that is down answers 503 with a clear message (and the failed call is accounted)', async () => {
        fake.reply({ error: new AIError('unavailable', 'The AI provider "ollama" cannot be reached at http://127.0.0.1:11434 (ECONNREFUSED).') });
        const res = await api().post('/ai/chat').set(auth('bob')).send({ message: 'Are you there?' });
        expect(res.status).toBe(503);
        expect(res.body.info).toContain('cannot be reached');
        const ds = await Database.getInstance();
        const failed = await ds.getRepository(AiUsage).findOne({ where: { user_id: ids.bob, status: 'error' } });
        expect(failed?.error_code).toBe('unavailable');
    });

    it('the calls to a model have their own rate limit per user (429); the reads do not spend it', async () => {
        config.AI.RATE_LIMIT = { ENABLED: true, MAX_REQUESTS: 2, WINDOW_SECONDS: 60 };
        try {
            expect((await api().post('/ai/embed').set(auth('bob')).send({ texts: ['a'] })).status).toBe(200);
            expect((await api().post('/ai/embed').set(auth('bob')).send({ texts: ['a'] })).status).toBe(200);
            const limited = await api().post('/ai/embed').set(auth('bob')).send({ texts: ['a'] });
            expect(limited.status).toBe(429);
            expect(limited.headers['retry-after']).toBeDefined();
            expect(limited.body.data).toEqual({ reason: 'rate_limited' });
            // Another user still has its budget
            expect((await api().post('/ai/embed').set(auth('alice')).send({ texts: ['a'] })).status).toBe(200);
            // 3.1.20: the reads and the settings do not spend it (only the global SERVER.RATE_LIMIT)
            for (const path of ['/ai/features', '/ai/tiers', '/ai/conversations', '/ai/usage']) {
                expect((await api().get(path).set(auth('bob'))).status).toBe(200);
            }
            // 3.2.3: nor does the search of Ctrl+K, which has its own count, four times as wide
            for (let i = 0; i < 8; i++) expect((await api().get('/ai/search').query({ q: 'returns' }).set(auth('bob'))).status).toBe(200);
            expect((await api().get('/ai/search').query({ q: 'returns' }).set(auth('bob'))).status).toBe(429);
        } finally {
            config.AI.RATE_LIMIT = { ENABLED: false, MAX_REQUESTS: 30, WINDOW_SECONDS: 60 };
        }
    });

    it('with MODULES.ai false the routes answer 404 with what to set (read on every request, no restart)', async () => {
        config.MODULES.ai = false;
        try {
            const off = await api().post('/ai/chat').set(auth('alice')).send({ message: 'hi' });
            expect(off.status).toBe(404);
            expect(off.body.info).toContain('MODULES.ai');
        } finally {
            config.MODULES.ai = true;
        }
        expect((await api().post('/ai/chat').set(auth('alice')).send({ message: 'hi' })).status).toBe(200);
    });
});
