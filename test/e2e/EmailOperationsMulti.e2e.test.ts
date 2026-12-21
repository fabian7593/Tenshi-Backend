import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { IEmailOptions } from '@TenshiJS/services/EmailServices/Interfaces/IEmailOptions';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { EmailAnnouncement } from '@TenshiJS/entity/EmailAnnouncement';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { ANNOUNCEMENT_JOB, AnnouncementService } from '@TenshiJS/builtin/email/services/AnnouncementService';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    Phase 4, steps 6 and 7, with companies. Required: the owner of a company (its admin) never reads the logs, the announcements,
    the email settings, the cache or the feature flags of the platform, nor anything of another company. An announcement to the
    people of one company reaches only its active members who want news, in their language, through the queue; the people of
    the other company never get it. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant
config.TENANCY.MODE = 'multi';
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e phase 4 multi-tenant: the email, the logs and the flags belong to the platform', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const announcements: number[] = [];
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const sent: IEmailOptions[] = [];

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: IEmailOptions) => { sent.push(options); return true; });
        jest.spyOn(EmailService.prototype, 'sendNow').mockImplementation(async (options: IEmailOptions) => { sent.push(options); return true; });
        app = await createApp();
        const ds = await Database.getInstance();
        const people: Array<[string, string, string]> = [['ownerA', 'en', 'ok'], ['memberA', 'es', 'ok'], ['quietA', 'en', 'unsubscribed'], ['ownerB', 'en', 'ok'], ['memberB', 'es', 'ok']];
        for (const [who, language, status] of people) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true, language, email_status: status,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        for (const [who, org] of [['ownerA', 'A'], ['ownerB', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await switchTo(who, orgs[org]);
        }
        // Members straight in the table (POST /organization_member/add is off by default: TENANCY.MEMBERS_DIRECT_ADD)
        for (const [owner, member, org] of [['ownerA', 'memberA', 'A'], ['ownerA', 'quietA', 'A'], ['ownerB', 'memberB', 'B']]) {
            await ds.query("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)",
                [orgs[org], ids[member], config.TENANCY.MEMBER_ROLE, ids[owner]]);
        }
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        if (announcements.length > 0) {
            await ds.getRepository(EmailAnnouncement).delete({ id: In(announcements) });
            await ds.getRepository(AuditLog).delete({ action: 'email.announcement_sent', entity_id: In(announcements.map(String)) });
            for (const id of announcements) {
                await ds.query('DELETE FROM jobs WHERE type = ? AND idempotency_key = ?', [ANNOUNCEMENT_JOB, `announcement:${id}`]);
            }
        }
        if (orgIds.length > 0) {
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ? AND user_id IN (?)', [startedAt, userIds]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const texts = { en: { subject: 'What is new', body: 'Reports by week.' }, es: { subject: 'Novedades', body: 'Reportes por semana.' } };
    const toCompany = (org: string) => ({ audience: { kind: 'companies', ids: [orgs[org]] }, texts });

    it('REQUIRED: the owner of a company reads nothing of the platform, nor of another company', async () => {
        const calls: Array<[string, string, object?]> = [
            ['get', '/email/settings'], ['post', '/email/test'], ['get', '/email/announcements'], ['get', '/email/announcements/audiences'],
            ['post', '/email/announcements/preview', toCompany('A')], ['post', '/email/announcements/preview', toCompany('B')],
            ['post', '/email/announcements/send', toCompany('A')], ['post', '/email/announcements/send', toCompany('B')],
            ['get', '/logs'], ['get', `/logs?person=${encodeURIComponent(emailOf('ownerB'))}`], ['get', '/features/flags'], ['get', '/cache/stats'],
        ];
        for (const who of ['ownerA', 'ownerB']) {
            for (const [method, path, body] of calls) {
                const res = await (api() as any)[method](path).set(as(who)).send(body ?? {});
                expect({ who, path, status: res.status }).toEqual({ who, path, status: 403 });
                // Nothing of the platform or of a company leaks in the refusal
                expect(JSON.stringify(res.body)).not.toContain(run);
            }
        }
        expect(sent).toEqual([]);
        expect(await (await Database.getInstance()).getRepository(EmailAnnouncement).countBy({ created_by: In([ids.ownerA, ids.ownerB]) })).toBe(0);
    });

    it('the super admin chooses companies: the preview counts only the active members of those', async () => {
        const audiences = await api().get('/email/announcements/audiences').query({ company: `Org A ${run}` }).set(as('root'));
        expect(audiences.status).toBe(200);
        expect(audiences.body.data.kinds).toContain('companies');
        expect(audiences.body.data.companies).toEqual([{ id: orgs.A, name: `Org A ${run}` }]);

        const res = await api().post('/email/announcements/preview').set(as('root')).send(toCompany('A'));
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ matching: 3, recipients: 2, unsubscribed: 1, without_consent: 0 });
        expect(res.body.data.by_language).toEqual(expect.arrayContaining([{ language: 'en', people: 1 }, { language: 'es', people: 1 }]));
    });

    it('an announcement to company A reaches its people in their language through the queue, never company B', async () => {
        const res = await api().post('/email/announcements/send').set(as('root')).send(toCompany('A'));
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ status: 'queued', recipients: 2, sent: 0, audience: 'companies', languages: ['en', 'es'] });
        announcements.push(res.body.data.id);
        const ds = await Database.getInstance();
        const jobs = await ds.query('SELECT payload FROM jobs WHERE type = ? AND idempotency_key = ?', [ANNOUNCEMENT_JOB, `announcement:${res.body.data.id}`]);
        expect(jobs).toHaveLength(1);
        // Only ids travel in the job
        expect(JSON.parse(jobs[0].payload)).toEqual({ announcementId: res.body.data.id });
        // No worker of another test may take it: this test runs it itself
        await ds.query('DELETE FROM jobs WHERE type = ? AND idempotency_key = ?', [ANNOUNCEMENT_JOB, `announcement:${res.body.data.id}`]);

        // The worker of the queue runs it
        await new AnnouncementService().deliver(res.body.data.id);
        const to = sent.map(options => [options.toMail, options.subject, options.category]);
        expect(to).toEqual(expect.arrayContaining([[emailOf('ownerA'), 'What is new', 'news'], [emailOf('memberA'), 'Novedades', 'news']]));
        expect(to).toHaveLength(2);
        expect(sent.every(options => options.headers?.['List-Unsubscribe'] !== undefined)).toBe(true);
        for (const who of ['quietA', 'ownerB', 'memberB']) expect(sent.map(options => options.toMail)).not.toContain(emailOf(who));

        // A second run (a retry of the queue) sends nothing again
        await new AnnouncementService().deliver(res.body.data.id);
        expect(sent).toHaveLength(2);

        const list = await api().get('/email/announcements').set(as('root'));
        expect(list.status).toBe(200);
        expect(list.body.data.find((item: any) => item.id === res.body.data.id)).toMatchObject({ status: 'sent', sent: 2, recipients: 2, subject: 'What is new' });
    });

    it('refuses an announcement nobody would get', async () => {
        await (await Database.getInstance()).query("UPDATE users SET email_status = 'unsubscribed' WHERE id IN (?)", [[ids.ownerB, ids.memberB]]);
        const res = await api().post('/email/announcements/send').set(as('root')).send(toCompany('B'));
        expect(res.status).toBe(409);
        expect(res.body.data).toEqual({ reason: 'no_recipients' });
    });
});
