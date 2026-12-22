import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import jsonwebtoken from 'jsonwebtoken';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { legacyPermissionKey } from '@TenshiJS/rbac/PermissionCatalog';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { User } from '@TenshiJS/entity/User';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { Log } from '@TenshiJS/entity/Log';
import { UnitDynamicCentral } from '@TenshiJS/entity/UnitDynamicCentral';
import { createApp } from '@TenshiJS/app/App';
import { renderEmail } from '@TenshiJS/services/EmailServices/EmailCatalog';
import { TestItem } from '../support/entities/TestItem';
import { requiredConsents } from '../support/consents';
import { TestItemRoutes, TEST_ITEM_MODULE } from './fixtures/TestItemRoutes';
import { describeWithDb, newRunId } from '../support/testEnv';
import { grantForTest } from '../support/rbac';
import { clearPasswordBlocklistCache } from '@TenshiJS/security/PasswordBlocklist';

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';

/** The emails "sent" during the run (EmailService.sendEmail is replaced: nothing leaves the machine). */
const sentEmails: Array<{ toMail: string; subject: string; message: string }> = [];

/** The emails lead to the front end (EMAIL.LINKS): the page that calls the route of [kind] is /confirm/{token} or /reset-password/{token}. */
const FRONT_END_PATH: Record<string, string> = { confirmation_register: 'confirm', verify_forgot_password: 'reset-password' };

function linkToken(kind: string, toMail: string): string {
    const segment = FRONT_END_PATH[kind] ?? kind;
    const email = [...sentEmails].reverse().find(e => e.toMail === toMail && e.message.includes(`/${segment}/`));
    const match = email?.message.match(new RegExp(`/${segment}/([A-Za-z0-9._-]+)`));
    if (!match) throw new Error(`no ${kind} link was sent to ${toMail}`);
    return match[1];
}

const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e: register, activate, login, CRUD, refresh, logout and security cases', () => {
    let app: Express;
    const tokens: Record<string, { access: string; refresh: string }> = {};

    const api = () => request(app);
    const auth = (who: string) => ({ authorization: `Bearer ${tokens[who].access}`, 'x-api-key': apiKey });
    let revokeTestPermissions: () => Promise<void> = async () => undefined;

    beforeAll(async () => {
        // A public entry for a route that validates roles (it must still refuse requests without JWT)
        config.HTTP_REQUEST.REQUEST_WITHOUT_JWT.push('/test_item/public_list');

        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: any) => {
            sentEmails.push(options);
            return true;
        });

        app = await createApp({ entities: [TestItem], routes: [new TestItemRoutes()] });
        // The permissions of the run live in the database (roles.json is only the seed): the
        // TEST_ITEM module for CUSTOMER (it only reaches its own rows); the super admin has every permission
        const crud = ['CREATE', 'UPDATE', 'DELETE', 'GET_BY_ID', 'GET_ALL'];
        revokeTestPermissions = await grantForTest('CUSTOMER', crud.map(action => legacyPermissionKey(TEST_ITEM_MODULE, action)));
    });

    afterAll(async () => {
        await revokeTestPermissions();
        const ds = await Database.getInstance();
        await ds.getRepository(TestItem).delete({ code: Like(`${run}-%`) });
        await ds.getRepository(UnitDynamicCentral).delete({ code: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        // The sessions of the logins of the run
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        // The tokens the run revoked (tenshi_revoked_tokens has no created_date: its column is revoked_at)
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        // The audit rows and the login tickets of the run (logins, CRUD, social login states)
        await ds.query('DELETE FROM audit_logs WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    async function register(who: string, extra: Record<string, unknown> = {}) {
        return api().post('/auth/register').set('x-api-key', apiKey).send({
            first_name: 'E2E', last_name: who, email: emailOf(who), password: PASSWORD, role_code: 'CUSTOMER', consents: requiredConsents(), ...extra
        });
    }

    async function login(email: string, password: string = PASSWORD) {
        return api().post('/auth/login').set('x-api-key', apiKey).send({ email, password });
    }

    async function registerAndLogin(who: string) {
        expect((await register(who)).status).toBe(200);
        const token = linkToken('confirmation_register', emailOf(who));
        expect((await api().get(`/confirmation_register/${token}`)).status).toBe(200);
        const res = await login(emailOf(who));
        expect(res.status).toBe(200);
        tokens[who] = { access: res.body.data.access_token, refresh: res.body.data.refresh_token };
    }

    //*************************************** */
    //   Happy path
    //*************************************** */
    it('answers the health check without JWT or API key', async () => {
        const res = await api().get('/health');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ status: 'ok' });
    });

    it('registers a customer that stays pending until the emailed link (no mass assignment)', async () => {
        const res = await register('alice', { account_status: 'active', is_active_from_email: true, fail_login_number: 0 });
        expect(res.status).toBe(200);
        expect(res.body.data.email).toBe(emailOf('alice'));
        expect(JSON.stringify(res.body)).not.toMatch(/password|\$2[aby]\$/);

        // Not active yet: a wrong password answers like for an account that does not exist; the right one says why it cannot enter
        const wrong = await login(emailOf('alice'), 'Wrong#Pass9');
        expect(wrong.status).toBe(401);
        expect(wrong.body.info).toBe('Incorrect email, user name or password');
        const early = await login(emailOf('alice'));
        expect(early.status).toBe(403);
        expect(early.body.data).toEqual({ reason: 'account_not_confirmed' });
    });

    it('activates the account once with the emailed link', async () => {
        const token = linkToken('confirmation_register', emailOf('alice'));
        const first = await api().get(`/confirmation_register/${token}`);
        expect(first.status).toBe(200);
        expect(first.body.info).toBe('Register Successful');
        // The link works once
        expect((await api().get(`/confirmation_register/${token}`)).status).toBe(401);
    });

    it('the confirmation link answers the page while debugging, and JSON when the client asks for it', async () => {
        const previous = config.SERVER.IS_DEBUGGING;
        config.SERVER.IS_DEBUGGING = true;
        // EMAIL.WELCOME_EMAIL (off by default) sends the welcome once the account is confirmed
        config.EMAIL.WELCOME_EMAIL = true;
        const welcomes = (who: string) => sentEmails.filter(mail => mail.toMail === emailOf(who) && mail.subject === renderEmail('welcomeEmail', null, {}).subject);
        try {
            expect((await register('page')).status).toBe(200);
            const page = await api().get(`/confirmation_register/${linkToken('confirmation_register', emailOf('page'))}`).set('Accept', 'text/html');
            expect(page.status).toBe(200);
            expect(page.type).toBe('text/html');

            expect((await register('json')).status).toBe(200);
            const json = await api().get(`/confirmation_register/${linkToken('confirmation_register', emailOf('json'))}`).set('Accept', 'application/json');
            expect(json.status).toBe(200);
            expect(json.type).toBe('application/json');
            expect(json.body.info).toBe('Register Successful');
            expect(welcomes('page')).toHaveLength(1);
            expect(welcomes('json')).toHaveLength(1);
        } finally {
            config.SERVER.IS_DEBUGGING = previous;
            config.EMAIL.WELCOME_EMAIL = false;
        }
        // Off by default: the account confirmed in the other tests got no welcome
        expect(welcomes('alice')).toHaveLength(0);
    });

    it('logs in and gets an access token, a refresh token and the screens', async () => {
        const res = await login(emailOf('alice'));
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual(expect.objectContaining({ access_token: expect.any(String), refresh_token: expect.any(String) }));
        tokens.alice = { access: res.body.data.access_token, refresh: res.body.data.refresh_token };
        const claims: any = jsonwebtoken.decode(tokens.alice.access);
        expect(claims.role).toBe('CUSTOMER');
    });

    it('does authenticated CRUD on the sample entity', async () => {
        const created = await api().post('/test_item/add').set(auth('alice')).send({ code: `${run}-a1`, name: 'first', tenant: 't1' });
        expect(created.status).toBe(200);
        const id = created.body.data.id;
        expect(created.body.data.user_id).toBeTruthy();

        const read = await api().get('/test_item/get').query({ id }).set(auth('alice'));
        expect(read.status).toBe(200);
        expect(read.body.data.name).toBe('first');
        // Helmet headers are on (independent of IS_DEBUGGING) and Express does not announce itself
        expect(read.headers['x-content-type-options']).toBe('nosniff');
        expect(read.headers['x-powered-by']).toBeUndefined();

        const edited = await api().put('/test_item/edit').query({ id }).set(auth('alice')).send({ name: 'edited' });
        expect(edited.status).toBe(200);
        expect(edited.body.data.name).toBe('edited');

        const list = await api().get('/test_item/get_all').query({ page: 1, size: 10 }).set(auth('alice'));
        expect(list.status).toBe(200);
        expect(list.body.data.map((i: any) => i.code)).toContain(`${run}-a1`);
        expect(list.body.pagination).toEqual(expect.objectContaining({ page: 1, size: 10 }));

        const removed = await api().delete('/test_item/delete').query({ id }).set(auth('alice'));
        expect(removed.status).toBe(200);
        expect((await api().get('/test_item/get').query({ id }).set(auth('alice'))).status).toBe(404);
    });

    it('Another customer cannot read, change or delete those rows', async () => {
        await registerAndLogin('bob');
        const created = await api().post('/test_item/add').set(auth('alice')).send({ code: `${run}-a2`, name: 'alice only' });
        const id = created.body.data.id;

        // 403 since 2.0 (the user is known; before it was 401)
        expect((await api().get('/test_item/get').query({ id }).set(auth('bob'))).status).toBe(403);
        expect((await api().put('/test_item/edit').query({ id }).set(auth('bob')).send({ name: 'by bob' })).status).toBe(403);
        expect((await api().delete('/test_item/delete').query({ id }).set(auth('bob'))).status).toBe(403);

        const bulk = await api().post('/test_item/delete_multiple').set(auth('bob')).send({ ids: [id] });
        expect(bulk.status).toBe(200);
        expect(bulk.body.data.success).toEqual([]);
        expect(bulk.body.data.errors).toEqual([{ index: 0, error: 'Not authorized for this entry', reason: 'unauthorized_item' }]);

        const bobList = await api().get('/test_item/get_all').set(auth('bob'));
        expect(bobList.body.data.map((i: any) => i.code)).not.toContain(`${run}-a2`);

        const still = await api().get('/test_item/get').query({ id }).set(auth('alice'));
        expect(still.status).toBe(200);
        expect(still.body.data.name).toBe('alice only');
    });

    it('the super admin does CRUD and bulk operations on the sample UDC module', async () => {
        const res = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        expect(res.status).toBe(200);
        tokens.admin = { access: res.body.data.access_token, refresh: res.body.data.refresh_token };

        const created = await api().post('/udc/add').set(auth('admin')).send({ code: `${run}-u1`, name: 'unit', value1: 'v' });
        expect(created.status).toBe(200);
        const id = created.body.data.id;
        expect((await api().put('/udc/edit').query({ id }).set(auth('admin')).send({ name: 'unit 2' })).body.data.name).toBe('unit 2');
        expect((await api().get('/udc/get').query({ id }).set(auth('admin'))).status).toBe(200);

        const bulk = await api().post('/udc/add_multiple').set(auth('admin')).send([
            { code: `${run}-u2`, name: 'b1', value1: 'x' }, { code: `${run}-u3`, name: 'b2', value1: 'y' }
        ]);
        expect(bulk.status).toBe(200);
        expect(bulk.body.data.success).toHaveLength(2);
        const ids = bulk.body.data.success.map((u: any) => u.id);

        const patched = await api().patch('/udc/edit_multiple_by_ids').set(auth('admin')).send({ ids, value2: 'patched' });
        expect(patched.body.data.success).toHaveLength(2);

        // A duplicated code: the client gets the curated message, never the SQL text with the value
        const duplicate = await api().post('/udc/add').set(auth('admin')).send({ code: `${run}-u1`, name: 'dup', value1: 'v' });
        expect(duplicate.status).toBe(409);
        // Our own stable code (the engine's errno and code never reach the client)
        expect(JSON.stringify(duplicate.body.data)).not.toMatch(/ER_DUP|1062|errno/);
        expect(duplicate.body.data).toEqual(expect.objectContaining(duplicate.body.data.reason ? { reason: 'conflict' } : { errors: [{ field: 'code', code: 'duplicate' }] }));
        expect(JSON.stringify(duplicate.body)).not.toContain(`${run}-u1`);

        const removed = await api().post('/udc/delete_multiple').set(auth('admin')).send({ ids: [...ids, id] });
        expect(removed.body.data.success).toHaveLength(3);
    });

    //*************************************** */
    //   Refresh and logout
    //*************************************** */
    it('Refreshes with the token in the body and keeps the role (permissions still work)', async () => {
        const res = await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: tokens.alice.refresh });
        expect(res.status).toBe(200);
        const refreshed = res.body.data.access_token;
        // tenshi-config.json rotates the refresh token (JWT.REFRESH_TOKEN.ROTATE): the new one replaces the old one
        expect(res.body.data.refresh_token).toEqual(expect.any(String));
        expect(res.body.data.refresh_token).not.toBe(tokens.alice.refresh);
        tokens.alice.refresh = res.body.data.refresh_token;
        expect((jsonwebtoken.decode(refreshed) as any).role).toBe('CUSTOMER');

        const list = await api().get('/test_item/get_all').set({ authorization: refreshed, 'x-api-key': apiKey });
        expect(list.status).toBe(200);
        tokens.alice.access = refreshed;
    });

    it('the GET /refresh_token/:token of 1.x answers 404 unless AUTH.LEGACY_GET_REFRESH is turned on (then it is marked as deprecated)', async () => {
        expect((await api().get(`/refresh_token/${tokens.alice.refresh}`).set('x-api-key', apiKey)).status).toBe(404);
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        config.AUTH.LEGACY_GET_REFRESH = true;
        try {
            const res = await api().get(`/refresh_token/${tokens.alice.refresh}`).set('x-api-key', apiKey);
            expect(res.status).toBe(200);
            expect(res.headers['deprecation']).toBe('true');
        } finally {
            config.AUTH.LEGACY_GET_REFRESH = false;
            warn.mockRestore();
        }
    });

    it('refuses invalid refresh tokens and access tokens used as refresh tokens', async () => {
        expect((await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: 'nope' })).status).toBe(401);
        expect((await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: tokens.alice.access })).status).toBe(401);
        expect((await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({})).status).toBe(400);
    });

    it('logout blocks the token with and without the Bearer prefix, and the refresh token sent with it', async () => {
        const res = await api().post('/auth/logout').set(auth('bob')).send({ refresh_token: tokens.bob.refresh });
        expect(res.status).toBe(200);

        expect((await api().get('/test_item/get_all').set({ authorization: `Bearer ${tokens.bob.access}`, 'x-api-key': apiKey })).status).toBe(401);
        // Before, the same token without "Bearer " still worked after the logout
        expect((await api().get('/test_item/get_all').set({ authorization: tokens.bob.access, 'x-api-key': apiKey })).status).toBe(401);
        expect((await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: tokens.bob.refresh })).status).toBe(401);
    });

    //*************************************** */
    //   Forgot / reset password
    //*************************************** */
    it('answers forgot password the same way whether the account exists or not', async () => {
        const known = await api().post('/forgot_password').set('x-api-key', apiKey).send({ email: emailOf('alice') });
        const unknown = await api().post('/forgot_password').set('x-api-key', apiKey).send({ email: emailOf('nobody') });
        expect(known.status).toBe(200);
        expect(unknown.status).toBe(known.status);
        expect(unknown.body).toEqual(known.body);
        expect(sentEmails.some(e => e.toMail === emailOf('nobody'))).toBe(false);

        const recoverUnknown = await api().post('/auth/recover_user').set('x-api-key', apiKey).send({ email: emailOf('nobody') });
        expect(recoverUnknown.status).toBe(200);
        expect(recoverUnknown.body.info).toBe(known.body.info);
    });

    it('a suspended account cannot open itself again: no new link, and the one from before is refused', async () => {
        const users = (await Database.getInstance()).getRepository(User);
        const recover = () => api().post('/auth/recover_user').set('x-api-key', apiKey).send({ email: emailOf('bob') });
        expect((await recover()).status).toBe(200);
        const before = (await users.findOneByOrFail({ email: emailOf('bob') })).active_register_token as string;
        expect(before).toBeTruthy();
        await users.update({ email: emailOf('bob') }, { account_status: 'suspended' as any });
        try {
            const emails = sentEmails.length;
            // The same answer, so nobody learns that the account is suspended
            expect((await recover()).status).toBe(200);
            expect(sentEmails.length).toBe(emails);
            expect((await api().get(`/confirmation_register/${before}`).set('Accept', 'application/json')).status).toBe(401);
            expect((await users.findOneByOrFail({ email: emailOf('bob') })).account_status).toBe('suspended');
        } finally {
            await users.update({ email: emailOf('bob') }, { account_status: 'active' as any, active_register_token: null as any });
        }
    });

    it('resets the password once, with the password policy, and closes the old sessions', async () => {
        const token = linkToken('verify_forgot_password', emailOf('alice'));
        const oldAccess = tokens.alice.access;

        const verify = await api().get(`/verify_forgot_password/${token}`);
        expect(verify.status).toBe(302);
        // A front end page that asks for JSON gets the address instead of the redirect
        const asJson = await api().get(`/verify_forgot_password/${token}`).set('Accept', 'application/json');
        expect(asJson.status).toBe(200);
        expect(asJson.body.data.reset_url).toContain(token);

        const weak = await api().post(`/reset_password/${token}`).set('x-api-key', apiKey).send({ password: 'weak' });
        expect(weak.status).toBe(400);
        expect(weak.body.data).toEqual({ field: 'password', rules: ['too_short', 'missing_uppercase', 'missing_digit', 'missing_symbol'] });

        // Sessions are closed by second: the new tokens must be signed after the reset second
        await new Promise(resolve => setTimeout(resolve, 1100));
        const reset = await api().post(`/reset_password/${token}`).set('x-api-key', apiKey).send({ password: 'Other#Pass2' });
        expect(reset.status).toBe(200);

        // Single use
        expect((await api().post(`/reset_password/${token}`).set('x-api-key', apiKey).send({ password: 'Third#Pass3' })).status).toBe(401);
        expect((await api().get(`/verify_forgot_password/${token}`)).status).toBe(401);

        // The token signed before the reset no longer works
        expect((await api().get('/test_item/get_all').set({ authorization: oldAccess, 'x-api-key': apiKey })).status).toBe(401);

        expect((await login(emailOf('alice'), PASSWORD)).status).toBe(401);
        await new Promise(resolve => setTimeout(resolve, 1100));
        const relogin = await login(emailOf('alice'), 'Other#Pass2');
        expect(relogin.status).toBe(200);
        tokens.alice.access = relogin.body.data.access_token;
        expect((await api().get('/test_item/get_all').set(auth('alice'))).status).toBe(200);
    });

    //*************************************** */
    //   Security cases
    //*************************************** */
    it('answers an unknown account and a wrong password the same way (no user enumeration)', async () => {
        const unknown = await login(emailOf('ghost'), 'Valid#Pass1');
        const wrong = await login(emailOf('alice'), 'Wrong#Pass9');
        expect(unknown.status).toBe(401);
        expect(wrong.status).toBe(401);
        expect(unknown.body).toEqual(wrong.body);
    });

    //*************************************** */
    //   Password and email rules
    //*************************************** */
    it('registers with any symbol in the password and refuses the ones that lack a part of the rule', async () => {
        const ok = await register('symbols', { password: 'Ñandú2026?' });
        expect(ok.status).toBe(200);
        for (const [who, password] of [['nosymbol', 'Abcdefg12'], ['spaces', 'Abc 12345 xyz'], ['long', 'Ab1!' + 'x'.repeat(125)]]) {
            const res = await register(who, { password });
            expect(res.status).toBe(400);
            // The answer says which rules failed (the codes, to mark a list) and never repeats the password
            expect(res.body.data).toEqual({ field: 'password', rules: [password.length > 100 ? 'too_long' : 'missing_symbol'] });
            expect(res.body.info).toBe(password.length > 100
                ? 'The password can have at most 128 characters'
                : 'The password needs a symbol (anything that is not a letter, a number or a space)');
            expect(JSON.stringify(res.body)).not.toContain(password);
        }
    });

    it('serves the password policy without JWT, and never the list of passwords', async () => {
        const res = await api().get('/auth/password-policy').set('x-api-key', apiKey);
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({
            min_length: 8, max_length: 128, require_lowercase: true, require_uppercase: true, require_digit: true,
            require_symbol: true, blocks_personal_info: true, blocks_common_passwords: false,
        });
        // The API key still applies (without it: the incomplete header answer)
        expect((await api().get('/auth/password-policy')).status).toBe(400);
    });

    it('refuses a password with the name or the email of the person, in register and in the admin routes', async () => {
        const register400 = await register('named', { last_name: 'Zebrowski', password: 'Zebrowski#2026' });
        expect(register400.status).toBe(400);
        expect(register400.body.data).toEqual({ field: 'password', rules: ['contains_personal_info'] });

        const email = emailOf('byadmin');
        const weak = await api().post('/user/add').set(auth('admin')).send({ first_name: 'By', last_name: 'Admin', email, password: 'weak' });
        expect(weak.status).toBe(400);
        expect(weak.body.data).toEqual({ field: 'password', rules: ['too_short', 'missing_uppercase', 'missing_digit', 'missing_symbol'] });

        const own = await api().post('/user/add').set(auth('admin')).send({ first_name: 'By', last_name: 'Admin', email, password: `${run}-byadmin#A1` });
        expect(own.status).toBe(400);
        expect(own.body.data.rules).toEqual(['contains_personal_info']);

        const created = await api().post('/user/add').set(auth('admin')).send({ first_name: 'By', last_name: 'Admin', email, password: 'Fresh#Pass-77', role_code: 'CUSTOMER' });
        expect(created.status).toBe(200);
        const id = created.body.data.id;

        // The owner is told, with a link of the front end to choose its own password (it works once)
        const notice = sentEmails.filter(mail => mail.toMail === email && mail.subject === renderEmail('accountCreatedByAdminEmail', null, {}).subject);
        expect(notice).toHaveLength(1);
        const resetToken = /\/reset-password\/([A-Za-z0-9._-]+)/.exec(notice[0].message)?.[1] ?? '';
        expect(resetToken.length).toBeGreaterThan(20);
        expect((await api().post(`/reset_password/${resetToken}`).set('x-api-key', apiKey).send({ password: 'Chosen#Pass-88' })).status).toBe(200);
        expect((await api().post(`/reset_password/${resetToken}`).set('x-api-key', apiKey).send({ password: 'Chosen#Pass-99' })).status).toBe(401);

        // Editing without a password leaves the policy alone; with a password it applies
        const rename = await api().put('/user/edit').query({ id }).set(auth('admin')).send({ first_name: 'Renamed' });
        expect(rename.status).toBe(200);
        const weakEdit = await api().put('/user/edit').query({ id }).set(auth('admin')).send({ password: 'weak' });
        expect(weakEdit.status).toBe(400);
        expect(weakEdit.body.data.field).toBe('password');
        const strongEdit = await api().put('/user/edit').query({ id }).set(auth('admin')).send({ password: 'Another#Pass-88' });
        expect(strongEdit.status).toBe(200);
        const pending = await login(email, 'Another#Pass-88');
        expect(pending.status).toBe(403); // still pending: not active yet (the password is right, so it says why)
        expect(pending.body.data).toEqual({ reason: 'account_not_confirmed' });
    });

    it('follows the configuration of the policy and the file of forbidden passwords, with no restart', async () => {
        const policy = config.AUTH.PASSWORD_POLICY;
        const original = { ...policy };
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-e2e-policy-'));
        const list = path.join(folder, 'list.txt');
        fs.writeFileSync(list, '# forbidden\npassword\n');
        try {
            policy.MIN_LENGTH = 14;
            policy.REQUIRE_SYMBOL = false;
            const short = await register('strictpolicy', { password: 'Abcdefgh12' });
            expect(short.status).toBe(400);
            expect(short.body.data.rules).toEqual(['too_short']);
            expect((await api().get('/auth/password-policy').set('x-api-key', apiKey)).body.data).toMatchObject({ min_length: 14, require_symbol: false });

            policy.MIN_LENGTH = 8;
            policy.BLOCKLIST_FILE = list;
            clearPasswordBlocklistCache();
            const listed = await register('listed', { password: 'Password123' });
            expect(listed.status).toBe(400);
            expect(listed.body.data.rules).toEqual(['common_password']);
            const view = await api().get('/auth/password-policy').set('x-api-key', apiKey);
            expect(view.body.data.blocks_common_passwords).toBe(true);
            expect(JSON.stringify(view.body)).not.toContain('forbidden');
            expect((await register('notlisted', { password: 'Purple-Engine-42' })).status).toBe(200);
        } finally {
            Object.assign(policy, original);
            clearPasswordBlocklistCache();
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });

    it('trims the email and lowers its domain before it validates and saves it, and refuses the ones that are not emails', async () => {
        const res = await register('norm', { email: `  ${run}-Norm@EXAMPLE.COM ` });
        expect(res.status).toBe(200);
        expect(res.body.data.email).toBe(`${run}-Norm@example.com`);
        for (const email of ['.a@b.com', 'a..b@c.com', 'a@b', 'a@-b.com', `${'a'.repeat(65)}@example.com`]) {
            const refused = await register('bademail', { email });
            expect(refused.status).toBe(400);
            expect(refused.body.info).toBe('Incorrect Email Format');
        }
        // The login also normalizes: the same account with the domain in capitals
        const upper = await login(`${emailOf('alice').split('@')[0]}@EXAMPLE.COM`, 'Other#Pass2');
        expect(upper.status).toBe(200);
    });

    it('the login checks no complexity: an account with an old, weaker password still enters', async () => {
        const ds = await Database.getInstance();
        const legacy = new User();
        legacy.email = emailOf('legacy');
        legacy.password = await hashPassword('weakpass');
        legacy.first_name = 'E2E';
        legacy.last_name = 'legacy';
        legacy.user_name = `${run}-legacy`;
        legacy.role_code = 'CUSTOMER';
        legacy.is_active_from_email = true;
        legacy.account_status = 'active';
        await ds.getRepository(User).save(legacy);

        expect((await login(emailOf('legacy'), 'weakpass')).status).toBe(200);
        // A wrong password that does not follow the rule answers like any wrong password, and so does one over 128 characters
        const wrong = await login(emailOf('legacy'), 'nope');
        const tooLong = await login(emailOf('legacy'), 'Aa1!'.repeat(33));
        const unknown = await login(emailOf('ghost'), 'Aa1!'.repeat(33));
        expect(wrong.status).toBe(401);
        expect(tooLong.status).toBe(401);
        expect(tooLong.body).toEqual(wrong.body);
        expect(unknown.body).toEqual(wrong.body);
        // No password at all is a missing field
        expect((await login(emailOf('legacy'), '')).status).toBe(400);
    });

    it('refuses expired and forged activation links', async () => {
        const expired = jsonwebtoken.sign({ id: 0, email: emailOf('alice'), role: 'CUSTOMER' }, config.JWT.REGISTER_TOKEN.SECRET_KEY, { expiresIn: -60 });
        expect((await api().get(`/confirmation_register/${expired}`)).status).toBe(401);
        const forged = jsonwebtoken.sign({ id: 0, email: emailOf('alice'), role: 'CUSTOMER' }, 'not-the-secret');
        expect((await api().get(`/active_user/${forged}`)).status).toBe(401);
    });

    it('a route that contains "/login" is not public any more', async () => {
        const res = await api().get('/auth/login_history').set('x-api-key', apiKey);
        expect(res.status).toBe(401); // missing Authorization header: no session
        expect(res.body.info).toMatch(/^You are not signed in/);
    });

    it('a public route that validates roles refuses requests without JWT', async () => {
        const res = await api().get('/test_item/public_list').set('x-api-key', apiKey);
        expect(res.status).toBe(401);
        expect(res.body.info).toBe('This user is not authorized to perform this function');
    });

    it('requires the API key and a valid JWT on private routes', async () => {
        expect((await api().get('/test_item/get_all').set({ authorization: tokens.alice.access })).status).toBe(400);
        expect((await api().get('/test_item/get_all').set({ authorization: tokens.alice.access, 'x-api-key': 'wrong' })).status).toBe(401);
        expect((await api().get('/test_item/get_all').set({ authorization: 'Bearer garbage', 'x-api-key': apiKey })).status).toBe(401);
    });

    it('answers unexpected errors and invalid JSON with generic messages', async () => {
        const boom = await api().get('/test_item/boom').set(auth('alice'));
        expect(boom.status).toBe(500);
        expect(boom.body.data).toMatch(/^Error reference: /);
        expect(boom.text).not.toContain('internal_secret_table');

        const broken = await api().post('/test_item/add').set(auth('alice')).set('Content-Type', 'application/json').send('{"code": ');
        expect(broken.status).toBe(400);
    });

    it('does not write tokens or password hashes to the logs', async () => {
        const ds = await Database.getInstance();
        const logs = await ds.getRepository(Log).find({ where: { created_date: MoreThanOrEqual(startedAt) } });
        expect(logs.length).toBeGreaterThan(0);
        const text = JSON.stringify(logs);
        expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./);
        expect(text).not.toMatch(/\$2[aby]\$\d{2}\$/);
        expect(text).not.toContain(PASSWORD);
    });

    it('answers CORS only to the configured origins', async () => {
        // The development web (port 3001) is in the allowed origins of tenshi-config.json
        const allowed = await api().get('/health').set('Origin', 'http://localhost:3001');
        expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3001');
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        const denied = await api().get('/health').set('Origin', 'https://evil.example.net');
        warn.mockRestore();
        expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('limits the requests per client with one shared limiter', async () => {
        const original = config.SERVER.RATE_LIMIT;
        config.SERVER.RATE_LIMIT = { ENABLED: true, MAX_REQUESTS: 3, WINDOW_SECONDS: 60, SKIP_PRIVATE_IPS: false };
        resetRateLimitForTests();
        try {
            const statuses: number[] = [];
            for (let i = 0; i < 5; i++) {
                statuses.push((await api().get('/role/get_all').set(auth('alice'))).status);
            }
            expect(statuses.slice(3)).toEqual([429, 429]);
        } finally {
            config.SERVER.RATE_LIMIT = original;
            resetRateLimitForTests();
        }
    });

    it('answers 404 for routes that do not exist', async () => {
        const res = await api().get('/does/not/exist').set(auth('alice'));
        expect(res.status).toBe(404);
        expect(res.body.info).toBe("Route doesn't exists");
    });
});
