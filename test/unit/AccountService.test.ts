import { ConstMessagesJson, ConstStatusJson } from '@TenshiJS/consts/Const';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import { getMessage } from '@TenshiJS/utils/jsonUtils';
import { answerRuleError } from '@TenshiJS/errors/answerRuleError';
import { eventBus } from '@TenshiJS/events/EventBus';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import * as nodeCache from '@TenshiJS/utils/nodeCacheUtils';
import * as logs from '@TenshiJS/utils/logsUtils';
import * as transaction from '@TenshiJS/persistance/Transaction';
import * as personLanguage from '@TenshiJS/i18n/PersonLanguage';
import { AccountRuleError, AccountService, PROFILE_FIELD_NAMES, profileToResponse } from '@TenshiJS/builtin/user/services/AccountService';
import { ACCOUNT_RULES } from '@TenshiJS/builtin/user/utils/AccountErrorRules';

/*
    AccountService (/me/profile and /me/password) without a database: the checks of the profile, the
    refusals of the password change and its order, with the repositories, the lock and the email faked.
*/

const CURRENT = 'Current#Pass1';
const NEXT = 'Brand#New2Pass';
const reqHandler: any = { getResponse: () => ({ locals: {} }) };
const jwt = (extra: any = {}): any => ({ id: '7', role: 'CUSTOMER', sid: 'session-1', ...extra });

async function thrown(work: () => Promise<unknown>): Promise<any> {
    try { await work(); } catch (error) { return error; }
    throw new Error('it did not throw');
}

function fakeHttp() {
    const fake: any = {
        dynamicError: (status: string, key: string) => ({ kind: 'key', status, key }),
        dynamicErrorMessageDirectly: (status: string, message: string, data?: unknown) => ({ kind: 'message', status, message, data }),
    };
    return fake as HttpAction;
}

describe('AccountService', () => {
    let user: any;
    let users: any;
    let sessions: any;
    let lock: any;
    let service: AccountService;
    let published: Array<{ name: string; payload: any }>;
    let sent: any[];
    let syncLanguage: jest.SpyInstance;

    beforeAll(async () => {
        user = {
            id: '7', first_name: 'Ana', last_name: 'Ejemplo', email: 'ana.ejemplo@example.com', user_name: null, phone_number: null,
            language: 'es', profile_picture_url: null, role_code: 'CUSTOMER', account_status: 'active', password: await hashPassword(CURRENT),
        };
    });

    beforeEach(() => {
        users = {
            findById: jest.fn(async () => user),
            update: jest.fn(async (_id: any, data: any) => ({ ...user, ...data })),
            withManager: jest.fn(function (this: any) { return this; }),
        };
        sessions = {
            endOthersOf: jest.fn(async () => ['session-2']),
            withManager: jest.fn(function (this: any) { return this; }),
        };
        lock = { check: jest.fn(async () => ({ locked: false, retryAfterSeconds: null })), registerFailure: jest.fn(async () => undefined) };
        service = new AccountService(users, sessions, lock);
        published = [];
        sent = [];
        jest.spyOn(eventBus, 'publish').mockImplementation((async (name: string, payload: any) => { published.push({ name, payload }); }) as any);
        jest.spyOn(logs, 'insertLogTracking').mockResolvedValue(undefined as any);
        jest.spyOn(nodeCache, 'markSessionsEnded').mockResolvedValue(undefined);
        syncLanguage = jest.spyOn(personLanguage, 'syncLanguagePreference').mockResolvedValue(undefined);
        jest.spyOn(transaction, 'withTransaction').mockImplementation(async (work: any) => work({ fake: 'manager' }));
        jest.spyOn(EmailService, 'getInstance').mockReturnValue({ sendEmail: async (mail: any) => { sent.push(mail); return true; } } as any);
    });

    afterEach(() => jest.restoreAllMocks());

    describe('the account of the token', () => {
        it('a request without a token, or with a token without id, is invalid_token', async () => {
            expect((await thrown(() => service.profileOf(null))).code).toBe('invalid_token');
            expect((await thrown(() => service.profileOf({} as any))).code).toBe('invalid_token');
            expect((await thrown(() => service.profileOf({ id: null } as any))).code).toBe('invalid_token');
        });

        it('an account that does not exist (any more) is not_found', async () => {
            users.findById.mockResolvedValueOnce(null);
            expect((await thrown(() => service.profileOf(jwt()))).code).toBe('not_found');
            // Logically deleted accounts are not read
            expect(users.findById).toHaveBeenCalledWith('7', true);
        });

        it('the profile has what is edited and what is read only, never the password or the tokens', () => {
            const NEWS = { subscribed: true };
            const profile = profileToResponse(user, NEWS);
            expect(Object.keys(profile).sort()).toEqual(['account_status', 'email', 'email_status', 'first_name', 'full_name', 'id', 'language', 'last_name', 'news_emails',
                'pending_email', 'phone_number', 'profile_picture_url', 'role', 'user_name']);
            expect(profile.full_name).toBe('Ana Ejemplo');
            // The address that waits for its link is shown only while the link is valid
            expect(profile.pending_email).toBeNull();
            expect(profileToResponse({ ...user, pending_email: 'new@example.com', pending_email_expires_at: new Date(Date.now() + 60_000) } as any, NEWS).pending_email).toBe('new@example.com');
            expect(profileToResponse({ ...user, pending_email: 'new@example.com', pending_email_expires_at: new Date(Date.now() - 60_000) } as any, NEWS).pending_email).toBeNull();
            expect(profileToResponse({ ...user, pending_email: 'new@example.com', pending_email_expires_at: null } as any, NEWS).pending_email).toBeNull();
            expect(JSON.stringify(profile)).not.toContain(user.password);
            expect(PROFILE_FIELD_NAMES).toEqual(['first_name', 'last_name', 'phone_number', 'language', 'profile_picture_url']);
        });
    });

    describe('updateProfile', () => {
        it('saves the fields of the profile trimmed, ignores the rest and publishes only the names of the fields', async () => {
            const result = await service.updateProfile(reqHandler, jwt(), {
                first_name: '  Bea ', phone_number: '  +506 5555 0000 ', language: 'en', profile_picture_url: 'https://example.com/a.png',
                // Never read from this route
                email: 'other@example.com', role_code: 'ADMIN', account_status: 'closed', id: '99', password: 'x', two_factor_enabled: true,
            });
            expect(users.update).toHaveBeenCalledWith('7', {
                first_name: 'Bea', phone_number: '+506 5555 0000', language: 'en', profile_picture_url: 'https://example.com/a.png',
            }, true);
            expect(result.first_name).toBe('Bea');
            // One language per account: the stored preference follows the profile
            expect(syncLanguage.mock.calls).toEqual([['7', 'en']]);
            expect(published).toEqual([{ name: 'user.profile_updated', payload: expect.objectContaining({
                userId: '7', fields: ['first_name', 'phone_number', 'language', 'profile_picture_url'] }) }]);
            expect(JSON.stringify(published)).not.toContain('Bea');
        });

        it('an empty text clears the optional fields; null does too; a path of this server is a valid picture', async () => {
            await service.updateProfile(reqHandler, jwt(), { phone_number: '   ', profile_picture_url: null });
            expect(users.update).toHaveBeenLastCalledWith('7', { phone_number: null, profile_picture_url: null }, true);
            await service.updateProfile(reqHandler, jwt(), { phone_number: null, profile_picture_url: '/uploads/me.png' });
            expect(users.update).toHaveBeenLastCalledWith('7', { phone_number: null, profile_picture_url: '/uploads/me.png' }, true);
            // Without a language in the request the preference is not touched
            expect(syncLanguage).not.toHaveBeenCalled();
        });

        it('without a field of the profile it is no_fields (and nothing is saved)', async () => {
            for (const body of [undefined, null, {}, { email: 'other@example.com', role_code: 'ADMIN' }]) {
                expect((await thrown(() => service.updateProfile(reqHandler, jwt(), body))).code).toBe('no_fields');
            }
            expect(users.update).not.toHaveBeenCalled();
            expect(published).toEqual([]);
        });

        it.each([
            ['first_name', 42, 'must be a text'],
            ['first_name', '   ', 'cannot be empty'],
            ['first_name', null, 'must be a text'],
            ['last_name', 'x'.repeat(251), 'up to 250'],
            ['language', 'not a language!!', ''],
            ['language', '', 'cannot be empty'],
            ['profile_picture_url', 'javascript:alert(1)', 'http(s) URL'],
            ['profile_picture_url', '//evil.example.com/a.png', 'http(s) URL'],
            ['profile_picture_url', 'data:image/png;base64,AAAA', 'http(s) URL'],
            ['phone_number', { number: 1 }, 'must be a text'],
        ])('an invalid %s (%j) is invalid_field with the name of the field', async (field, value, text) => {
            const error = await thrown(() => service.updateProfile(reqHandler, jwt(), { [field]: value }));
            expect(error).toBeInstanceOf(AccountRuleError);
            expect(error.code).toBe('invalid_field');
            expect(error.field).toBe(field);
            expect(error.message).toContain(text);
            expect(users.update).not.toHaveBeenCalled();
        });

        it('an account that disappears while saving is not_found', async () => {
            users.update.mockResolvedValueOnce(null);
            expect((await thrown(() => service.updateProfile(reqHandler, jwt(), { first_name: 'Bea' }))).code).toBe('not_found');
            expect(published).toEqual([]);
        });
    });

    describe('changePassword', () => {
        it('needs both passwords, as texts', async () => {
            for (const body of [undefined, {}, { current_password: CURRENT }, { new_password: NEXT }, { current_password: '', new_password: NEXT },
                                { current_password: CURRENT, new_password: '' }, { current_password: 1, new_password: NEXT }, { current_password: CURRENT, new_password: ['x'] }]) {
                expect((await thrown(() => service.changePassword(reqHandler, jwt(), body))).code).toBe('required_fields');
            }
            expect(lock.registerFailure).not.toHaveBeenCalled();
        });

        it('a locked account is refused before the password is checked, with the seconds to wait', async () => {
            lock.check.mockResolvedValueOnce({ locked: true, retryAfterSeconds: 90 });
            const error = await thrown(() => service.changePassword(reqHandler, jwt(), { current_password: CURRENT, new_password: NEXT }));
            expect(error.code).toBe('account_locked');
            expect(error.retryAfterSeconds).toBe(90);
            expect(lock.registerFailure).not.toHaveBeenCalled();
            expect(users.update).not.toHaveBeenCalled();
        });

        it('a wrong current password counts as a failed login and is wrong_password; so does one that is too long', async () => {
            for (const current of ['Wrong#Pass1', 'x'.repeat(5000)]) {
                const error = await thrown(() => service.changePassword(reqHandler, jwt(), { current_password: current, new_password: NEXT }));
                expect(error.code).toBe('wrong_password');
            }
            expect(lock.registerFailure).toHaveBeenCalledTimes(2);
            expect(lock.registerFailure).toHaveBeenCalledWith('7');
            expect(users.update).not.toHaveBeenCalled();
            expect(sessions.endOthersOf).not.toHaveBeenCalled();
        });

        it('the new password follows the policy (with the email and the name of the user), and is not the current one', async () => {
            const weak = await thrown(() => service.changePassword(reqHandler, jwt(), { current_password: CURRENT, new_password: 'short' }));
            expect(weak.code).toBe('password_policy');
            expect(weak.passwordRules).toEqual(expect.arrayContaining(['too_short']));
            const personal = await thrown(() => service.changePassword(reqHandler, jwt(), { current_password: CURRENT, new_password: 'My#Ejemplo123' }));
            expect(personal.passwordRules).toContain('contains_personal_info');
            const same = await thrown(() => service.changePassword(reqHandler, jwt(), { current_password: CURRENT, new_password: CURRENT }));
            expect(same.code).toBe('same_password');
            expect(users.update).not.toHaveBeenCalled();
            expect(lock.registerFailure).not.toHaveBeenCalled();
        });

        it('saves the hash, ends the other sessions (keeping this one), tells the owner and publishes the security event', async () => {
            await service.changePassword(reqHandler, jwt(), { current_password: CURRENT, new_password: NEXT });

            const [id, data, logical] = users.update.mock.calls[0];
            expect([id, logical]).toEqual(['7', true]);
            expect(data).toEqual(expect.objectContaining({ has_password: true, fail_login_number: 0, locked_until: null, forgot_password_token: null }));
            expect(data.password).not.toBe(NEXT);
            expect(data.password).toMatch(/^\$2[aby]\$/);
            expect(users.withManager).toHaveBeenCalledWith({ fake: 'manager' });
            expect(sessions.endOthersOf).toHaveBeenCalledWith('7', 'session-1', 'password_changed', '7');
            expect(nodeCache.markSessionsEnded).toHaveBeenCalledWith(['session-2']);
            expect(published).toEqual([{ name: 'user.password_changed', payload: expect.objectContaining({ userId: '7', via: 'change' }) }]);
            expect(JSON.stringify(published)).not.toContain(NEXT);
            expect(sent).toHaveLength(1);
            expect(sent[0].toMail).toBe(user.email);
            expect(sent[0].subject).toBe('Tu contraseña cambió');
            expect(sent[0].message).toContain('Ana Ejemplo');
            expect(sent[0].message).not.toContain(NEXT);
        });

        it('a token without session (of before 2.0) keeps none; an account without language gets the email in the default language', async () => {
            users.findById.mockResolvedValueOnce({ ...user, language: null });
            await service.changePassword(reqHandler, jwt({ sid: undefined }), { current_password: CURRENT, new_password: NEXT });
            expect(sessions.endOthersOf).toHaveBeenCalledWith('7', null, 'password_changed', '7');
            expect(sent[0].subject).toBe('Your password was changed');
            sessions.endOthersOf.mockClear();
            await service.changePassword(reqHandler, jwt({ sid: '' }), { current_password: CURRENT, new_password: NEXT });
            expect(sessions.endOthersOf).toHaveBeenCalledWith('7', null, 'password_changed', '7');
        });
    });

    describe('ACCOUNT_RULES', () => {
        it('answers each code with its status and text', async () => {
            const cases: Array<[any, any]> = [
                [new AccountRuleError('invalid_token', 'x'), { kind: 'key', status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.INVALID_TOKEN }],
                [new AccountRuleError('no_fields', 'x'), { kind: 'key', status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.PROFILE_NO_FIELDS }],
                [new AccountRuleError('required_fields', 'x'), { kind: 'key', status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.REQUIRED_FIELDS }],
                [new AccountRuleError('wrong_password', 'x'), { kind: 'message', status: ConstStatusJson.VALIDATIONS, message: getMessage(ConstMessagesJson.CURRENT_PASSWORD_WRONG), data: { reason: 'current_password_wrong' } }],
                [new AccountRuleError('same_password', 'x'), { kind: 'message', status: ConstStatusJson.VALIDATIONS, message: getMessage(ConstMessagesJson.PASSWORD_SAME_AS_CURRENT), data: { reason: 'same_as_current' } }],
                [new AccountRuleError('account_locked', 'x'), { kind: 'message', status: ConstStatusJson.TOO_MANY_REQUESTS, message: getMessage(ConstMessagesJson.ACCOUNT_LOCKED), data: { reason: 'account_locked' } }],
                [new AccountRuleError('not_found', 'x'), { kind: 'key', status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.DONT_EXISTS }],
                [new AccountRuleError('invalid_field', 'language is wrong', 'language'),
                    { kind: 'message', status: ConstStatusJson.REGEX, message: 'language is wrong', data: { field: 'language' } }],
                [new AccountRuleError('password_policy', 'x', null, ['too_short']),
                    { kind: 'message', status: ConstStatusJson.REGEX, message: 'The password needs at least 8 characters', data: { field: 'password', rules: ['too_short'] } }],
                // An error without rules still answers the 400 envelope
                [new AccountRuleError('password_policy', 'x'), { kind: 'message', status: ConstStatusJson.REGEX, message: '', data: { field: 'password', rules: [] } }],
            ];
            for (const [error, expected] of cases) {
                const answer: any = await answerRuleError(fakeHttp(), error, ACCOUNT_RULES);
                expect(answer.kind === 'message' ? { ...answer, data: answer.data } : answer).toEqual(expected);
            }
            expect(await answerRuleError(fakeHttp(), new Error('other'), ACCOUNT_RULES)).toBeNull();
        });
    });
});
