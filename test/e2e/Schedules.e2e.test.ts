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
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { AiConversation, AiMessage, AiRun, AiRunStep, AiUsage } from '@TenshiJS/ai/entities';
import { AIError } from '@TenshiJS/ai/AIErrors';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { resetAgentModels } from '@TenshiJS/ai/agents/exam/AgentModels';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { schedulePrivacyHandler } from '@TenshiJS/builtin/schedules/privacy/SchedulePrivacy';
import { purgeScheduleRuns, runDueSchedules } from '@TenshiJS/builtin/schedules/services/ScheduleWorker';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.1.26 end to end, multi-tenant with credits: what a person schedules runs by itself as them. A task of the AI ends in a
    conversation, and one that changes something waits for its approval; a dashboard arrives with its file; the cap of credits,
    the hours that passed, the failures in a row and who is not in the company any more; and nobody sees the ones of another
    person. The hour is moved by hand in the table. It only removes what it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant, with credits
config.TENANCY.MODE = 'multi';
config.MODULES.credits = true;
const original = {
    provider: config.AI.PROVIDER, model: config.AI.MODEL, exam: config.AI.AGENTS.EXAM.MODE, schedules: { ...config.SCHEDULES }, modules: { ...config.MODULES },
};
config.AI.AGENTS.EXAM.MODE = 'off';
const run = newRunId();
const MODEL = `fake-${run}`;
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const HOUR = 60 * 60_000;

describeWithDb('e2e 3.1.26: what runs by itself', () => {
    let app: Express;
    let sent: jest.SpyInstance;
    const api = () => request(app);
    const fake = new FakeProvider({ model: MODEL });
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    let org = '';
    let dashboard = '';
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 1, BACKOFF_MAX_MS: 5 }) });
    const sql = async (text: string, values: unknown[] = []) => (await Database.getInstance()).query(text, values);

    const WHEN = { frequency: 'daily', time: '18:00', time_zone: 'America/Costa_Rica' };
    const TASK = { kind: 'task', target_id: 'write-email', options: { values: { recipient: 'Ana', topic: 'the meeting' } }, ...WHEN };
    const add = (who: string, body: Record<string, unknown>) => api().post('/schedules').set(as(who)).send(body);
    const put = (who: string, path: string, body: Record<string, unknown>) => api().put(`/schedules/${path}`).set(as(who)).send(body);
    const view = async (who: string) => (await api().get('/schedules').set(as(who))).body.data;
    const one = async (who: string, id: string) => (await api().get(`/schedules/${id}`).set(as(who))).body.data;
    const runsOf = async (who: string, id: string) => (await api().get(`/schedules/${id}/runs`).set(as(who))).body.data.runs;
    const made = async (who: string, body: Record<string, unknown>) => {
        const res = await add(who, body);
        if (res.status !== 200) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
        return res.body.data;
    };
    /** Its hour came [ago] ms ago: the job of the minute takes it and the queue does it. */
    const itsHour = async (id: string, ago = 30_000) => {
        await sql('UPDATE schedules SET next_run_at = ? WHERE id = ?', [new Date(Math.floor((Date.now() - ago) / 1000) * 1000), id]);
        const queued = await runDueSchedules();
        await worker.runUntilIdle();
        return queued;
    };
    const noticesOf = (who: string): Promise<Array<{ code: string; subject: string; text: string; short: string; payload: any }>> =>
        sql('SELECT notification AS code, subject, email_message AS text, notification_message AS short, payload FROM user_notifications WHERE user_receive = ? AND notification LIKE ? ORDER BY id', [ids[who], 'SCHEDULE%']);
    const emails = () => sent.mock.calls.map(([options]) => options);
    const conversationOf = async (who: string, link: string) => (await api().get(`/ai/conversations/${link.split('/').pop()}`).set(as(who))).body.data;

    beforeAll(async () => {
        sent = jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        Object.assign(config.MODULES, { ai: true, reports: true, schedules: true, notification: true, queue: true });
        resetCapabilitiesCacheForTests();
        resetAI();
        resetAgentModels();
        AIProviderFactory.useProvider(fake);
        app = await createApp();
        await sql('INSERT INTO ai_credit_rates (provider, model, input_per_million, output_per_million) VALUES (?, ?, ?, ?)', ['fake', MODEL, 1_000, 1_000]);
        const ds = await Database.getInstance();
        for (const who of ['owner', 'member']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true, language: who === 'member' ? 'es' : 'en',
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        org = (await api().post('/organization/add').set(as('owner')).send({ name: `Org ${run}` })).body.data.id;
        await sql("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)", [org, ids.member, config.ROLES.CLIENT_ROLE, ids.owner]);
        for (const who of ['owner', 'member']) {
            tokens[who] = (await api().post('/me/organization').set(as(who)).send({ organization_id: org })).body.data.access_token;
        }
        expect((await api().post(`/credits/wallets/organization/${org}/adjust`).set(as('root')).set('Idempotency-Key', `${run}-credits`)
            .send({ amount: 1_000_000, reason: 'test credits' })).status).toBe(200);
        dashboard = (await api().post('/reports/dashboards').set(as('owner')).send({
            scope: 'person', title: 'The team', widgets: [{ id: 'a', title: 'People', size: 'small', query: { dataset: 'members', measures: ['count'] } }],
        })).body.data.id;
        expect(dashboard).toEqual(expect.any(String));
    }, 120000);

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const schedules = (await sql('SELECT id FROM schedules WHERE user_id IN (?)', [userIds])).map((row: any) => row.id);
        if (schedules.length > 0) await sql('DELETE FROM schedule_runs WHERE schedule_id IN (?)', [schedules]);
        await sql('DELETE FROM schedules WHERE user_id IN (?)', [userIds]);
        await sql("DELETE FROM jobs WHERE type IN ('schedule.run', 'ai.run') AND created_date >= ?", [startedAt]);
        await sql('DELETE FROM report_dashboards WHERE user_id IN (?)', [userIds]);
        await sql('DELETE FROM user_notifications WHERE user_receive IN (?)', [userIds]);
        const runs = await ds.getRepository(AiRun).find({ where: { user_id: In(userIds) } });
        if (runs.length > 0) {
            await ds.getRepository(AiRunStep).delete({ run_id: In(runs.map(item => item.id)) });
            await ds.getRepository(AiRun).delete({ id: In(runs.map(item => item.id)) });
        }
        const conversations = await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } });
        if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations.map(item => item.id)) });
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In([org, ...userIds]) } })).map(wallet => wallet.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await sql('DELETE FROM organization_invitations WHERE organization_id = ?', [org]);
        await sql('DELETE FROM organization_members WHERE organization_id = ?', [org]);
        await sql('DELETE FROM organizations WHERE id = ?', [org]);
        await sql('DELETE FROM ai_credit_rates WHERE model = ?', [MODEL]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await sql('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        Object.assign(config.AI, { PROVIDER: original.provider, MODEL: original.model });
        config.AI.AGENTS.EXAM.MODE = original.exam;
        config.SCHEDULES = original.schedules;
        Object.assign(config.MODULES, original.modules);
        resetCapabilitiesCacheForTests();
        resetAI();
        resetAgentModels();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    beforeEach(async () => {
        fake.setHandler(() => 'Dear Ana: see you there.');
        config.SCHEDULES = { ...original.schedules };
        resetRateLimitForTests();
        // Each test looks at its own: the ones of before do not run any more
        await sql('UPDATE schedules SET active = 0 WHERE user_id IN (?)', [Object.values(ids)]);
        await sql('DELETE FROM user_notifications WHERE user_receive IN (?)', [Object.values(ids)]);
        sent.mockClear();
    });

    it('a task is scheduled with its blanks, and what is wrong is said before it is kept', async () => {
        const empty = await view('owner');
        expect(empty).toEqual({
            schedules: [], kinds: [{ kind: 'task', spends: true, files: [] }, { kind: 'dashboard', spends: false, files: ['xlsx', 'pdf', 'pptx'] }],
            limits: { mine: 20, default_credits: config.AI.AGENTS.DEFAULT_MAX_CREDITS, max_credits: config.AI.AGENTS.MAX_CREDITS },
        });
        const schedule = await made('owner', { ...TASK, frequency: 'weekly', days: [5, 1], max_credits: 40 });
        expect(schedule).toEqual(expect.objectContaining({
            kind: 'task', target_id: 'write-email', title: 'Write an email', options: { values: { recipient: 'Ana', topic: 'the meeting' }, tier: 'standard' },
            frequency: 'weekly', days: [1, 5], time: '18:00', time_zone: 'America/Costa_Rica', max_credits: 40, email: true, active: true, off_reason: null, last: null,
        }));
        expect(new Date(schedule.next_run_at).getTime()).toBeGreaterThan(Date.now());
        expect(new Date(schedule.next_run_at).toISOString()).toMatch(/T00:00:00\.000Z$/);

        // A blank without its value, a task nobody has, a kind that is not there, a dashboard of nobody
        const missing = await add('owner', { ...TASK, options: { values: { recipient: 'Ana' } } });
        expect(missing.status).toBe(400);
        expect(missing.body.data.errors[0].field).toEqual(expect.stringContaining('topic'));
        expect((await add('owner', { ...TASK, target_id: 'nothing' })).status).toBe(404);
        expect((await add('owner', { ...TASK, kind: 'shell' })).body.data.errors[0].field).toBe('kind');
        expect((await add('owner', { kind: 'dashboard', target_id: '999999', ...WHEN })).status).toBe(404);
        expect((await add('owner', { kind: 'dashboard', target_id: dashboard, options: { file: 'exe' }, ...WHEN })).status).toBe(400);
        // The audit says what and when, never the values
        const [audit] = await sql("SELECT changes FROM audit_logs WHERE action = 'schedule.created' AND entity_id = ?", [schedule.id]);
        expect(JSON.stringify(audit.changes)).toContain('Write an email');
        expect(JSON.stringify(audit.changes)).not.toContain('the meeting');
        await api().delete(`/schedules/${schedule.id}`).set(as('owner'));
    });

    it('at its hour it asks as the person: a conversation, one notice and one email with the link and never the answer', async () => {
        const schedule = await made('owner', TASK);
        // Before its hour nothing happens
        expect(await runDueSchedules()).toBe(0);
        expect(await itsHour(schedule.id)).toBe(1);
        // The same minute again, or another machine: nothing more
        expect(await runDueSchedules()).toBe(0);

        const after = await one('owner', schedule.id);
        expect(after.last).toEqual(expect.objectContaining({ status: 'done', reason: null, by_hand: false, link: expect.stringMatching(/^\/ai\/chat\/[0-9a-f-]{36}$/) }));
        expect(after.last.credits).toBeGreaterThan(0);
        expect(new Date(after.next_run_at).getTime()).toBeGreaterThan(Date.now());
        const conversation = await conversationOf('owner', after.last.link);
        expect(conversation.messages.map((message: any) => message.role)).toEqual(['user', 'assistant']);
        expect(conversation.messages[0].content).toContain('the meeting');
        expect(conversation.messages[0].task).toEqual(expect.objectContaining({ title: 'Write an email' }));

        const [notice, ...more] = await noticesOf('owner');
        expect(more).toHaveLength(0);
        expect(notice).toEqual(expect.objectContaining({ code: 'SCHEDULE_DONE', subject: '“Write an email” is ready', short: 'Open it to see the result.' }));
        expect(notice.payload.action_url).toBe(`/open?company=${org}&to=${after.last.link}`);
        expect(emails()).toHaveLength(1);
        expect(emails()[0].toMail).toBe(emailOf('owner'));
        expect(emails()[0].message).toContain(`to=${after.last.link}`);
        expect(JSON.stringify([emails()[0].message, notice])).not.toContain('see you there');
    });

    it('what changes something waits for the approval; meanwhile its next hour is skipped, and the decision ends it', async () => {
        const email = emailOf('invited');
        const schedule = await made('owner', { kind: 'task', target_id: 'invite-person', options: { values: { email, role: config.ROLES.CLIENT_ROLE } }, max_credits: 500, ...WHEN });
        fake.reply({ toolCalls: [{ id: 'i-1', name: 'organization_invite', arguments: { email } }] });
        await itsHour(schedule.id);
        const waiting = (await one('owner', schedule.id)).last;
        expect(waiting).toEqual(expect.objectContaining({ status: 'waiting', link: expect.stringMatching(/^\/ai\/chat\//) }));
        const invited = () => sql('SELECT id FROM organization_invitations WHERE organization_id = ? AND email = ?', [org, email]);
        expect(await invited()).toHaveLength(0);
        expect((await noticesOf('owner')).map(notice => notice.code)).toEqual(['SCHEDULE_WAITING']);
        const [waitingRun] = await sql('SELECT id, max_credits FROM ai_runs WHERE user_id = ?', [ids.owner]);
        expect(waitingRun.max_credits).toBe(500);

        // Its next hour, and "run now": the one before is still open
        expect(await itsHour(schedule.id)).toBe(0);
        expect((await runsOf('owner', schedule.id)).map((item: any) => [item.status, item.reason])).toEqual([['skipped', 'open'], ['waiting', null]]);
        // Approved in the conversation: the change is made and the time is done
        fake.reply('Done, I invited them.');
        expect((await api().post(`/ai/runs/${waitingRun.id}/continue`).set(as('owner')).send({ approve: true })).status).toBe(200);
        await worker.runUntilIdle();
        expect(await invited()).toHaveLength(1);
        expect((await runsOf('owner', schedule.id)).map((item: any) => item.status)).toEqual(['skipped', 'done']);
    });

    it('never passes the credits of one time: the call is not made, and after three times in a row it turns itself off', async () => {
        const schedule = await made('owner', { ...TASK, max_credits: 1 });
        const before = fake.requests.length;
        for (const failures of [1, 2, 3]) {
            await itsHour(schedule.id);
            const now = await one('owner', schedule.id);
            expect(now.last).toEqual(expect.objectContaining({ status: 'failed', reason: 'cap', credits: 0 }));
            expect([now.active, now.off_reason]).toEqual(failures < 3 ? [true, null] : [false, 'failures']);
        }
        expect(fake.requests).toHaveLength(before);
        const notices = await noticesOf('owner');
        expect(notices.map(notice => notice.code)).toEqual(['SCHEDULE_FAILED', 'SCHEDULE_FAILED', 'SCHEDULE_OFF']);
        expect(notices[0].text).toContain('more credits than the most you allow');
        // Off: its hour does nothing. On again starts the count from zero
        expect(await itsHour(schedule.id)).toBe(0);
        const on = (await put('owner', `${schedule.id}/active`, { active: true })).body.data;
        expect([on.active, on.off_reason]).toEqual([true, null]);
        expect((await sql('SELECT failures FROM schedules WHERE id = ?', [schedule.id]))[0].failures).toBe(0);
        // With enough credits it runs, and "run now" does not move its hours
        const changed = (await put('owner', schedule.id, { ...TASK, max_credits: 500 })).body.data;
        const hand = await api().post(`/schedules/${schedule.id}/run`).set(as('owner'));
        expect(hand.body.data.last).toEqual(expect.objectContaining({ status: 'queued', by_hand: true }));
        // The one of a moment ago is in the queue: not twice
        const twice = await api().post(`/schedules/${schedule.id}/run`).set(as('owner'));
        expect([twice.status, twice.body.data.reason]).toEqual([409, 'schedule_open']);
        await worker.runUntilIdle();
        const after = await one('owner', schedule.id);
        expect([after.last.status, after.next_run_at]).toEqual(['done', changed.next_run_at]);
    });

    it('an hour that passed long ago is skipped, one of a moment ago runs; a provider that is down is tried again', async () => {
        const schedule = await made('owner', TASK);
        expect(await itsHour(schedule.id, 13 * HOUR)).toBe(0);
        expect((await one('owner', schedule.id)).last).toEqual(expect.objectContaining({ status: 'skipped', reason: 'late' }));
        expect(await itsHour(schedule.id, 2 * HOUR)).toBe(1);
        expect((await one('owner', schedule.id)).last.status).toBe('done');

        // Down until the queue tries again: the same time goes on, it is not another one
        const attempts = async () => Number((await sql("SELECT MAX(attempts) AS n FROM jobs WHERE type = 'schedule.run' AND created_date >= ?", [startedAt]))[0].n);
        let down = true;
        fake.setHandler(() => {
            if (down) throw new AIError('unavailable', 'the provider is down', { provider: 'fake', retryable: true });
            return 'Now yes.';
        });
        const recovered = (async () => {
            while (await attempts() < 2) await new Promise(resolve => setTimeout(resolve, 5));
            down = false;
        })();
        await itsHour(schedule.id);
        for (let i = 0; i < 20 && (await one('owner', schedule.id)).last.status === 'running'; i++) {
            await new Promise(resolve => setTimeout(resolve, 50));
            await worker.runUntilIdle();
        }
        await recovered;
        expect((await one('owner', schedule.id)).last).toEqual(expect.objectContaining({ status: 'done' }));
        expect((await runsOf('owner', schedule.id))).toHaveLength(3);
    });

    it('a dashboard arrives with its link and its file by email; without email, only in the app', async () => {
        const options = { period: 'last_7_days', file: 'xlsx' };
        const schedule = await made('owner', { kind: 'dashboard', target_id: dashboard, options, ...WHEN });
        expect(schedule).toEqual(expect.objectContaining({ title: 'The team', max_credits: null, options: { period: 'last_7_days', from: null, to: null, file: 'xlsx' } }));
        await itsHour(schedule.id);
        const { last } = await one('owner', schedule.id);
        expect(last).toEqual(expect.objectContaining({ status: 'done', credits: 0, link: `/reports/${dashboard}?period=last_7_days` }));
        const [mail] = emails();
        expect(mail.attachments).toEqual([{ filename: expect.stringMatching(/^the-team-\d{4}-\d{2}-\d{2}\.xlsx$/), content: expect.any(Buffer) }]);
        expect((await noticesOf('owner'))[0].text).toContain('The file is attached');

        sent.mockClear();
        await put('owner', schedule.id, { kind: 'dashboard', target_id: dashboard, options, ...WHEN, email: false });
        await itsHour(schedule.id);
        expect(emails()).toHaveLength(0);
        expect((await noticesOf('owner')).map(notice => notice.code)).toEqual(['SCHEDULE_DONE', 'SCHEDULE_DONE']);

        // The SaaS does not want its data in an email: only the link, also in the one that asked for the file
        config.SCHEDULES.EMAIL_FILES = false;
        await put('owner', schedule.id, { kind: 'dashboard', target_id: dashboard, options, ...WHEN });
        await itsHour(schedule.id);
        expect(emails()[0].attachments).toEqual([]);
        expect((await view('owner')).kinds[1].files).toEqual([]);

        // The dashboard is deleted: it says why
        await api().delete(`/reports/dashboards/${dashboard}`).set(as('owner'));
        await itsHour(schedule.id);
        expect((await one('owner', schedule.id)).last).toEqual(expect.objectContaining({ status: 'failed', reason: 'not_available' }));
    });

    it('is only of who made it, with a limit per person, and it can be taken away or deleted with the account', async () => {
        const mine = await made('member', TASK);
        expect((await view('owner')).schedules.map((item: any) => item.id)).not.toContain(mine.id);
        for (const call of [api().get(`/schedules/${mine.id}`), api().get(`/schedules/${mine.id}/runs`), api().post(`/schedules/${mine.id}/run`), api().delete(`/schedules/${mine.id}`),
                            api().put(`/schedules/${mine.id}`).send(TASK), api().put(`/schedules/${mine.id}/active`).send({ active: false })]) {
            expect((await call.set(as('owner'))).status).toBe(404);
        }
        // The same person outside this company does not reach it either (each change of company answers new tokens)
        const moveTo = async (organizationId: string | null) => {
            tokens.member = (await api().post('/me/organization').set(as('member')).send({ organization_id: organizationId })).body.data.access_token;
        };
        await moveTo(null);
        expect((await api().get(`/schedules/${mine.id}`).set(as('member'))).status).toBe(404);
        expect((await api().delete(`/schedules/${mine.id}`).set(as('member'))).status).toBe(404);
        await moveTo(org);
        expect((await one('member', mine.id)).active).toBe(true);
        config.SCHEDULES.MAX_PERSON = 1;
        const over = await add('member', TASK);
        expect([over.status, over.body.data.reason, over.body.data.max]).toEqual([409, 'too_many_schedules', 1]);

        const manager = (await Database.getInstance()).manager;
        const exported: any = await schedulePrivacyHandler.export!({ userId: ids.member, manager } as any);
        expect(exported.schedules).toEqual([expect.objectContaining({ title: 'Escribir un correo', time: '18:00', days: [] })]);
        await itsHour(mine.id);
        expect((await noticesOf('member'))[0]).toEqual(expect.objectContaining({ subject: '«Escribir un correo» ya está' }));
        await schedulePrivacyHandler.erase!({ userId: ids.member, manager } as any);
        expect((await view('member')).schedules).toEqual([]);
        expect(await sql('SELECT id FROM schedule_runs WHERE schedule_id = ?', [mine.id])).toEqual([]);
    });

    it('who is not in the company any more: it turns itself off without writing to them; old history goes', async () => {
        const schedule = await made('member', TASK);
        await sql("UPDATE organization_members SET status = 'suspended' WHERE organization_id = ? AND user_id = ?", [org, ids.member]);
        const before = fake.requests.length;
        await itsHour(schedule.id);
        expect(fake.requests).toHaveLength(before);
        const [row] = await sql('SELECT active, off_reason FROM schedules WHERE id = ?', [schedule.id]);
        expect([Number(row.active), row.off_reason]).toEqual([0, 'no_access']);
        expect(await noticesOf('member')).toHaveLength(0);
        expect(emails()).toHaveLength(0);

        await sql('UPDATE schedule_runs SET created_date = ? WHERE schedule_id = ?', [new Date(Date.now() - 91 * 24 * HOUR), schedule.id]);
        expect(await purgeScheduleRuns()).toBeGreaterThanOrEqual(1);
        expect(await sql('SELECT id FROM schedule_runs WHERE schedule_id = ?', [schedule.id])).toEqual([]);
    });

    it('off in the app there is no page, and without its module a kind is not offered', async () => {
        config.MODULES.reports = false;
        expect((await view('owner')).kinds.map((kind: any) => kind.kind)).toEqual(['task']);
        config.MODULES.reports = true;
        config.MODULES.schedules = false;
        resetCapabilitiesCacheForTests();
        expect((await api().get('/schedules').set(as('owner'))).status).toBe(404);
        config.MODULES.schedules = true;
        resetCapabilitiesCacheForTests();
    });
});
