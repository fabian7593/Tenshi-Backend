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
import { AiConversation, AiMessage, AiRun, AiRunStep, AiTask, AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { registerAITask, unregisterAITask } from '@TenshiJS/ai/tasks/AITasks';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { aiPrivacyHandler } from '@TenshiJS/builtin/ai/privacy/AIPrivacy';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.1.24 in multi-tenant mode with agencies: the tasks in cards (d33). The ones of the SaaS come from its code in the
    language of the person and only for who may use their tools; the ones of a company are written by who has ai.tasks, for
    everybody or some roles, and an agency may share its own; each person has theirs. Using one asks its text in the chat:
    the server writes it with the values of its blanks, a change waits for an approval as always, and the conversation keeps
    its title. It removes only what it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant, with agencies
config.TENANCY.MODE = 'multi';
const originalShape = config.TENANCY.SUB_ACCOUNTS;
config.TENANCY.SUB_ACCOUNTS = true;
const original = { exam: config.AI.AGENTS.EXAM.MODE, tasks: { ...config.AI.TASKS }, features: { ...config.AI.FEATURES } };
config.AI.AGENTS.EXAM.MODE = 'off';
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const QUOTE = { scope: 'space', title: 'Follow up a quote', description: 'For a customer that did not answer.', text: 'Write an email to [Customer] about the quote of [topic]. Thank [customer].' };

describeWithDb('e2e 3.1.24 multi-tenant: the tasks in cards, of the SaaS, of the company and of each person', () => {
    let app: Express;
    const api = () => request(app);
    const fake = new FakeProvider({});
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    const view = async (who: string) => {
        const res = await api().get('/ai/tasks').set(as(who));
        expect(res.status).toBe(200);
        return res.body.data;
    };
    const titles = async (who: string, origin: string) => (await view(who)).tasks.filter((task: any) => task.origin === origin).map((task: any) => task.title);
    const add = (who: string, body: Record<string, unknown>) => api().post('/ai/tasks').set(as(who)).send(body);
    const put = (who: string, id: string, body: Record<string, unknown>) => api().put(`/ai/tasks/${id}`).set(as(who)).send(body);
    const del = (who: string, id: string) => api().delete(`/ai/tasks/${id}`).set(as(who));
    const use = (who: string, id: string, values: Record<string, unknown> = {}, body: Record<string, unknown> = {}) =>
        api().post('/ai/chat').set(as(who)).send({ task: { id, values }, ...body });
    const asked = () => {
        const { messages } = fake.requests[fake.requests.length - 1];
        return String(messages[messages.length - 1].content);
    };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        resetCapabilitiesCacheForTests();
        resetAI();
        AIProviderFactory.useProvider(fake);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['owner', 'member', 'wsOwner']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true, language: who === 'member' ? 'es' : 'en',
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        for (const [who, org] of [['owner', 'A'], ['wsOwner', 'W']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
        }
        // W is a client workspace the agency A still owns; the member is of A
        await ds.query("UPDATE organizations SET parent_id = ?, billing_mode = 'each' WHERE id = ?", [orgs.A, orgs.W]);
        await ds.query("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)",
            [orgs.A, ids.member, config.ROLES.CLIENT_ROLE, ids.owner]);
        await switchTo('owner', orgs.A);
        await switchTo('member', orgs.A);
        await switchTo('wsOwner', orgs.W);
    }, 120000);

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        if (orgIds.length > 0) await ds.getRepository(AiTask).delete({ space: In(orgIds.map(id => `org:${id}`)) });
        const runs = (await ds.getRepository(AiRun).find({ where: { user_id: In(userIds) } })).map(item => item.id);
        if (runs.length > 0) {
            await ds.getRepository(AiRunStep).delete({ run_id: In(runs) });
            await ds.getRepository(AiRun).delete({ id: In(runs) });
        }
        const conversations = (await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } })).map(conversation => conversation.id);
        if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations) });
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        if (orgIds.length > 0) {
            await ds.query('DELETE FROM ai_knowledge_policies WHERE space IN (?)', [orgIds.map(id => `org:${id}`)]);
            await ds.query('UPDATE organizations SET parent_id = NULL WHERE id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        config.TENANCY.SUB_ACCOUNTS = originalShape;
        config.AI.AGENTS.EXAM.MODE = original.exam;
        config.AI.TASKS = original.tasks;
        config.AI.FEATURES = original.features;
        resetCapabilitiesCacheForTests();
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    beforeEach(() => {
        fake.setHandler(() => 'Done.');
        resetRateLimitForTests();
    });

    it('the ones of the SaaS: in the language of the person, only with the tools of their role, and AI.TASKS.SAMPLES turns them off', async () => {
        const owner = await view('owner');
        expect(owner).toEqual(expect.objectContaining({ can_manage: true, can_share: true, limits: { title: 80, description: 160, text: 4000, blanks: 6, mine: 50, company: 100 } }));
        const ofTheApp = owner.tasks.filter((task: any) => task.origin === 'app');
        expect(ofTheApp.map((task: any) => task.id)).toEqual(expect.arrayContaining(['team-summary', 'invite-person', 'write-email']));
        const invite = ofTheApp.find((task: any) => task.id === 'invite-person');
        expect(invite).toEqual(expect.objectContaining({ title: 'Invite a person', can_edit: false, roles: null, uses: { app: true, sources: false, web: false } }));
        expect(invite.fields.map((field: any) => [field.name, field.label, field.kind])).toEqual([['email', 'Email', 'email'], ['role', 'Role', 'choice']]);
        // The roles below the own one: never the owner
        const choices = invite.fields[1].choices.map((choice: any) => choice.value);
        expect(choices).toContain(config.ROLES.CLIENT_ROLE);
        expect(choices).not.toContain('org_owner');

        // A member cannot see the team nor invite: those two are not there; the others, in Spanish
        const member = await view('member');
        expect(member).toEqual(expect.objectContaining({ can_manage: false, can_share: false, roles: [] }));
        const mine = member.tasks.filter((task: any) => task.origin === 'app');
        expect(mine.map((task: any) => task.id)).not.toContain('invite-person');
        expect(mine.find((task: any) => task.id === 'write-email')).toEqual(expect.objectContaining({ title: 'Escribir un correo', text: expect.stringContaining('[recipient]') }));
        expect((await use('member', 'invite-person', { email: emailOf('x'), role: config.ROLES.CLIENT_ROLE })).status).toBe(404);

        config.AI.TASKS.SAMPLES = ['write-email'];
        try {
            expect((await view('owner')).tasks.map((task: any) => task.id)).toEqual(['write-email']);
        } finally {
            config.AI.TASKS.SAMPLES = original.tasks.SAMPLES;
        }
    });

    it('the server writes the question with the values; the conversation keeps the title and the values', async () => {
        const res = await use('member', 'write-email', { recipient: 'Luis', topic: 'the [new] price: $& and $1' });
        expect(res.status).toBe(200);
        // The text in Spanish, with the values as they were written (a bracket inside a value is not a blank)
        expect(asked()).toContain('Escribe un correo para Luis sobre esto: the [new] price: $& and $1.');
        const kept = (await api().get(`/ai/conversations/${res.body.data.conversation_id}`).set(as('member'))).body.data;
        expect(kept.title).toBe('Escribir un correo: Luis, the [new] price: $& and $1');
        expect(kept.messages[0]).toEqual(expect.objectContaining({
            role: 'user', content: expect.stringContaining('Luis'),
            task: { id: 'write-email', title: 'Escribir un correo', values: [{ label: '¿Para quién?', value: 'Luis' }, { label: '¿Sobre qué?', value: 'the [new] price: $& and $1' }] },
        }));
        expect(kept.messages[1].task).toBeNull();
        // A question the person writes has no task, and the two ways at once are refused
        expect((await api().post('/ai/chat').set(as('member')).send({ message: 'Hi', task: { id: 'write-email' } })).status).toBe(400);
    });

    it('a blank without its value, too long, not an email or out of its options answers 400 and the model is not called', async () => {
        const calls = fake.requests.length;
        const missing = await use('owner', 'invite-person', { email: emailOf('x') });
        expect(missing.status).toBe(400);
        expect(missing.body.data.errors).toEqual([expect.objectContaining({ field: 'task.values.role', code: 'required' })]);
        expect((await use('owner', 'invite-person', { email: 'not an email', role: config.ROLES.CLIENT_ROLE })).body.data.errors[0].field).toBe('task.values.email');
        expect((await use('owner', 'invite-person', { email: emailOf('x'), role: 'owner' })).body.data.errors[0]).toEqual(expect.objectContaining({ field: 'task.values.role', code: 'invalid' }));
        expect((await use('owner', 'write-email', { recipient: 'a'.repeat(201), topic: 'x' })).body.data.errors[0].code).toBe('too_long');
        expect((await use('owner', 'nothing-like-this')).status).toBe(404);
        expect(fake.requests.length).toBe(calls);
    });

    it('a task that changes something waits for the approval like any question', async () => {
        const email = emailOf('new');
        fake.reply({ toolCalls: [{ id: 'i-1', name: 'organization_invite', arguments: { email, role_code: config.ROLES.CLIENT_ROLE } }] });
        const res = await use('owner', 'invite-person', { email, role: config.ROLES.CLIENT_ROLE });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual(expect.objectContaining({ finish_reason: 'awaiting_approval', run: expect.objectContaining({ status: 'paused' }) }));
        const waiting = (await api().get(`/ai/conversations/${res.body.data.conversation_id}`).set(as('owner'))).body.data;
        expect(waiting.title).toBe(`Invite a person: ${email}, ${res.body.data.run ? waiting.messages[0].task.values[1].value : ''}`);
        expect(waiting.messages[0].task).toEqual(expect.objectContaining({ id: 'invite-person', values: [{ label: 'Email', value: email }, { label: 'Role', value: expect.any(String) }] }));
        expect((await api().post(`/ai/runs/${res.body.data.run.id}/close`).set(as('owner')).send({})).status).toBe(200);
    });

    it('of the company: only who has ai.tasks writes them, for everybody or some roles; audited without the text', async () => {
        expect((await add('member', QUOTE)).status).toBe(403);
        const created = await add('owner', { ...QUOTE, uses: { general: true, app: false } });
        expect(created.status).toBe(200);
        const task = created.body.data;
        expect(task).toEqual(expect.objectContaining({
            origin: 'company', title: 'Follow up a quote', uses: { general: true, app: false }, roles: null, shared_with_clients: false, can_edit: true,
            updated_by: 'Ana Ejemplo owner', unavailable_reason: null,
        }));
        // [Customer] and [customer] are one blank
        expect(task.fields.map((field: any) => [field.name, field.kind])).toEqual([['Customer', 'long_text'], ['topic', 'long_text']]);
        // A member uses it and cannot change it
        const seen = (await view('member')).tasks.find((item: any) => item.id === task.id);
        expect(seen).toEqual(expect.objectContaining({ can_edit: false, roles: null, shared_with_clients: null, updated_by: expect.any(String) }));
        expect((await put('member', task.id, QUOTE)).status).toBe(403);
        expect((await del('member', task.id)).status).toBe(403);
        expect((await use('member', task.id, { customer: 'Luis', TOPIC: 'bread' })).status).toBe(200);
        expect(asked()).toContain('Write an email to Luis about the quote of bread. Thank Luis.');

        // Only for another role: the member does not see it nor uses it
        const high = (await view('owner')).roles.map((role: any) => role.code).find((code: string) => code !== config.ROLES.CLIENT_ROLE);
        expect((await put('owner', task.id, { ...QUOTE, roles: [high] })).body.data.roles).toEqual([high]);
        expect(await titles('member', 'company')).toEqual([]);
        expect((await use('member', task.id, { customer: 'Luis', topic: 'bread' })).status).toBe(404);
        expect(await titles('owner', 'company')).toEqual(['Follow up a quote']);
        expect((await put('owner', task.id, { ...QUOTE, roles: ['nobody'] })).status).toBe(400);
        expect((await put('owner', task.id, { ...QUOTE, scope: 'person' })).status).toBe(400);

        const audits = await (await Database.getInstance()).getRepository(AuditLog).find({ where: { entity: 'ai_task', entity_id: task.id } as any, order: { id: 'ASC' } as any });
        expect(audits.map(audit => audit.action)).toEqual(['ai_task.created', 'ai_task.updated']);
        expect(JSON.stringify(audits)).not.toContain('Write an email');
        expect((await del('owner', task.id)).body.data).toEqual({ id: task.id, deleted: true });
        expect((await del('owner', task.id)).status).toBe(404);
    });

    it('mine: only I see it, whatever my role; the limits of the text and of how many', async () => {
        const created = await add('member', { scope: 'person', title: '  My   day ', text: 'Help me plan [day].' });
        expect(created.status).toBe(200);
        expect(created.body.data).toEqual(expect.objectContaining({ origin: 'mine', title: 'My day', description: '', can_edit: true, shared_with_clients: null }));
        expect(await titles('owner', 'mine')).toEqual([]);
        expect((await put('owner', created.body.data.id, { scope: 'person', title: 'x', text: 'y' })).status).toBe(404);
        expect((await use('owner', created.body.data.id, { day: 'Monday' })).status).toBe(404);
        // It is first in the list
        expect((await view('member')).tasks[0].title).toBe('My day');

        const refuse = async (body: Record<string, unknown>, field: string, code: string) => {
            const res = await add('member', { scope: 'person', title: 'x', text: 'y', ...body });
            expect(res.status).toBe(400);
            expect(res.body.data?.errors?.[0]).toEqual(expect.objectContaining({ field, code }));
        };
        await refuse({ title: 'a'.repeat(81) }, 'title', 'too_long');
        await refuse({ text: 'a'.repeat(4001) }, 'text', 'too_long');
        await refuse({ text: '[a] [b] [c] [d] [e] [f] [g]' }, 'text', 'out_of_range');
        await refuse({ scope: 'everybody' }, 'scope', 'invalid');
        await refuse({ roles: ['admin'] }, 'roles', 'invalid');
        await refuse({ uses: { sources: false, general: false, web: false, app: false } }, 'uses', 'invalid');
        config.AI.TASKS.MAX_PERSON = 1;
        try {
            const full = await add('member', { scope: 'person', title: 'x', text: 'y' });
            expect(full.status).toBe(409);
            expect(full.body.data).toEqual(expect.objectContaining({ reason: 'too_many_tasks', max: 1 }));
        } finally {
            config.AI.TASKS.MAX_PERSON = original.tasks.MAX_PERSON;
        }
    });

    it('an agency shares its tasks with its client workspaces, which use them and never change them', async () => {
        const created = (await add('owner', { ...QUOTE, title: 'Of the agency', shared_with_clients: true })).body.data;
        expect(created.shared_with_clients).toBe(true);
        const shared = (await view('wsOwner')).tasks.find((task: any) => task.id === created.id);
        expect(shared).toEqual(expect.objectContaining({ origin: 'agency', can_edit: false, shared_with_clients: null }));
        expect((await use('wsOwner', created.id, { customer: 'Luis', topic: 'bread' })).status).toBe(200);
        expect((await put('wsOwner', created.id, QUOTE)).status).toBe(403);
        // A client workspace is not an agency: it shares nothing
        expect((await view('wsOwner')).can_share).toBe(false);
        expect((await add('wsOwner', { ...QUOTE, shared_with_clients: true })).status).toBe(400);
        expect((await put('owner', created.id, { ...QUOTE, title: 'Of the agency', shared_with_clients: false })).status).toBe(200);
        expect(await titles('wsOwner', 'agency')).toEqual([]);
    });

    it('what a task uses: a lock of the company wins; without what it needs it says why and does not run', async () => {
        const created = (await add('owner', { scope: 'person', title: 'With the app', text: 'Who are we?', uses: { app: true, sources: false } })).body.data;
        expect((await use('owner', created.id)).status).toBe(200);
        expect(fake.requests[fake.requests.length - 1].system).toContain('You can also use this application for the person');
        const rules = { sources: { mode: 'on' }, general: { mode: 'choice', default: true }, web: { mode: 'off' } };
        const write = (app: Record<string, unknown>) => api().put('/ai/knowledge').set(as('owner')).send({ ...rules, app });
        // The sources are locked on: the wish of the task to leave them out does not count, and it is not an error
        expect((await write({ mode: 'choice', default: true })).status).toBe(200);
        expect((await use('owner', created.id)).status).toBe(200);
        // The app is off: the task says why, and the ones of the SaaS that need it are not there
        expect((await write({ mode: 'off' })).status).toBe(200);
        expect((await view('owner')).tasks.find((task: any) => task.id === created.id).unavailable_reason).toBe('off');
        const refused = await use('owner', created.id);
        expect(refused.status).toBe(409);
        expect(refused.body.data).toEqual(expect.objectContaining({ reason: 'task_unavailable', why: 'off' }));
        expect((await view('owner')).tasks.map((task: any) => task.id)).not.toContain('team-summary');
        expect((await write({ mode: 'choice', default: true })).status).toBe(200);
    });

    it('a SaaS adds its own, with a permission and choices that depend on the person; off in the configuration they do not exist', async () => {
        registerAITask({
            name: 'close-day', title: 'Close the day', description: 'The sales of a shop.', text: 'Summarize the sales of [shop].',
            fields: [{ name: 'shop', kind: 'choice', choices: async person => [{ value: 'center', label: `Center of ${person.role}` }] }], permission: 'ai.tasks',
        });
        try {
            const task = (await view('owner')).tasks.find((item: any) => item.id === 'close-day');
            expect(task.fields[0].choices).toEqual([{ value: 'center', label: 'Center of org_owner' }]);
            expect((await view('member')).tasks.map((item: any) => item.id)).not.toContain('close-day');
            expect((await use('owner', 'close-day', { shop: 'center' })).status).toBe(200);
            expect(asked()).toContain('Summarize the sales of center.');
            config.AI.FEATURES.TASKS = false;
            expect((await api().get('/ai/tasks').set(as('owner'))).status).toBe(404);
            expect((await use('owner', 'close-day', { shop: 'center' })).status).toBe(404);
        } finally {
            config.AI.FEATURES.TASKS = true;
            unregisterAITask('close-day');
        }
    });

    it('privacy: a person exports their own; erasing them deletes theirs and forgets who wrote those of the company', async () => {
        const ds = await Database.getInstance();
        await add('owner', { scope: 'person', title: 'Only mine', text: 'Something' });
        await add('owner', { ...QUOTE, title: 'Of everybody' });
        const exported: any = await aiPrivacyHandler.export!({ userId: ids.owner, manager: ds.manager } as any);
        expect(exported.tasks).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Only mine', text: 'Something' })]));
        expect(exported.tasks.map((task: any) => task.title)).not.toContain('Of everybody');
        await aiPrivacyHandler.erase!({ userId: ids.owner, manager: ds.manager } as any);
        expect(await ds.getRepository(AiTask).count({ where: { scope: 'person', user_id: ids.owner } })).toBe(0);
        expect((await ds.getRepository(AiTask).findOneByOrFail({ title: 'Of everybody', space: `org:${orgs.A}` })).updated_by).toBeNull();
    });
});
