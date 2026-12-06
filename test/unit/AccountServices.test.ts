import JWTService from '@TenshiJS/helpers/JWT';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import { getMessage } from '@TenshiJS/utils/jsonUtils';
import { ConstMessagesJson, ConstStatusJson } from '@TenshiJS/consts/Const';
import { RuleError } from '@TenshiJS/errors/RuleError';
import { answerRuleError, RuleTable } from '@TenshiJS/errors/answerRuleError';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { OAuthError } from '@TenshiJS/oauth/OAuthErrors';
import { sha256Hex } from '@TenshiJS/security/randomTokens';
import { createSignedDownload } from '@TenshiJS/uploads/SignedDownloads';
import { AuthRuleError, AuthService } from '@TenshiJS/builtin/auth/services/AuthService';
import { AUTH_RULES, SESSION_LIMIT_RULES } from '@TenshiJS/builtin/auth/utils/AuthErrorRules';
import { SessionLimitError } from '@TenshiJS/builtin/auth/services/SessionLimit';
import { OAuthAccountError, OAuthLoginService } from '@TenshiJS/builtin/auth/services/OAuthLoginService';
import { OAUTH_ACCOUNT_RULES, OAUTH_PROVIDER_RULES } from '@TenshiJS/builtin/auth/utils/OAuthErrorRules';
import { DocumentRuleError, DocumentService } from '@TenshiJS/builtin/document/services/DocumentService';
import { DOCUMENT_RULES } from '@TenshiJS/builtin/document/utils/DocumentErrorRules';
import { EmailRuleError, UserEmailService } from '@TenshiJS/builtin/email/services/UserEmailService';
import { EMAIL_RULES } from '@TenshiJS/builtin/email/utils/EmailErrorRules';
import { UserRuleError, UserService } from '@TenshiJS/builtin/user/services/UserService';
import { USER_RULES } from '@TenshiJS/builtin/user/utils/UserErrorRules';

/*
    The services of the account routes (auth, oauth, document, email, user) without a database: the
    refusals they throw before touching a table, and the tables that turn each code into the same
    status and text the controllers answered before.
*/

/** A fake HttpAction that says which answer a table chose. */
function fakeHttp() {
    const fake: any = {
        dynamicError: (status: string, key: string) => ({ kind: 'key', status, key }),
        dynamicErrorMessageDirectly: (status: string, message: string, data?: unknown) => ({ kind: 'message', status, message, ...(data !== undefined ? { data } : {}) }),
    };
    return fake as HttpAction;
}

/** The error [work] throws (it must throw). */
async function thrown(work: () => Promise<unknown>): Promise<any> {
    try {
        await work();
    } catch (error) {
        return error;
    }
    throw new Error('it did not throw');
}

const answer = (error: Error, table: RuleTable | RuleTable[]) => answerRuleError(fakeHttp(), error, table);
const noRequest: any = {};

describe('the tables of the account routes answer the same statuses and texts', () => {
    it('AUTH_RULES', async () => {
        const cases: [string, string, string][] = [
            ['required_fields', ConstStatusJson.VALIDATIONS, ConstMessagesJson.REQUIRED_FIELDS],
            ['consent_type_unknown', ConstStatusJson.VALIDATIONS, ConstMessagesJson.CONSENT_TYPE_UNKNOWN],
            ['role_not_public', ConstStatusJson.FORBIDDEN, ConstMessagesJson.ROLE_AUTH_ERROR],
            ['invalid_credentials', ConstStatusJson.UNAUTHORIZED, ConstMessagesJson.INVALID_CREDENTIALS],
            ['invalid_token', ConstStatusJson.UNAUTHORIZED, ConstMessagesJson.INVALID_TOKEN],
        ];
        for (const [code, status, key] of cases) {
            expect(await answer(new AuthRuleError(code as any, 'x'), AUTH_RULES)).toEqual({ kind: 'key', status, key });
        }
        // The refusals a screen must tell apart carry a stable data { reason } next to the text
        const withReason: [string, string, string, string][] = [
            ['account_locked', ConstStatusJson.UNAUTHORIZED, ConstMessagesJson.ACCOUNT_LOCKED, 'account_locked'],
            ['account_not_confirmed', ConstStatusJson.FORBIDDEN, ConstMessagesJson.ACCOUNT_NOT_CONFIRMED, 'account_not_confirmed'],
            ['account_suspended', ConstStatusJson.FORBIDDEN, ConstMessagesJson.ACCOUNT_SUSPENDED, 'account_suspended'],
            ['rate_limited', ConstStatusJson.TOO_MANY_REQUESTS, ConstMessagesJson.TOO_MANY_REQUESTS, 'rate_limited'],
        ];
        for (const [code, status, key, reason] of withReason) {
            expect(await answer(new AuthRuleError(code as any, 'x'), AUTH_RULES))
                .toEqual({ kind: 'message', status, message: getMessage(key), data: { reason } });
        }        expect(await answer(new SessionLimitError(), SESSION_LIMIT_RULES))
            .toEqual({ kind: 'message', status: ConstStatusJson.CONFLICT, message: getMessage(ConstMessagesJson.TOO_MANY_SESSIONS), data: { reason: 'too_many_sessions' } });
        // The password policy answers the text of the failed rules and their codes (what the password needs)
        expect(await answer(new AuthRuleError('password_policy', 'x', null, ['too_short', 'missing_symbol']), AUTH_RULES))
            .toEqual({
                kind: 'message', status: ConstStatusJson.REGEX,
                message: 'The password needs at least 8 characters. The password needs a symbol (anything that is not a letter, a number or a space)',
                data: { field: 'password', rules: ['too_short', 'missing_symbol'] },
            });
        // An error without rules still answers the 400 envelope
        expect(await answer(new AuthRuleError('password_policy', 'x'), AUTH_RULES))
            .toEqual({ kind: 'message', status: ConstStatusJson.REGEX, message: '', data: { field: 'password', rules: [] } });
    });

    it('OAUTH_PROVIDER_RULES and OAUTH_ACCOUNT_RULES: every refusal that a screen tells apart carries its stable data { reason }', async () => {
        const provider: [string, string, string, string][] = [
            ['not_configured', ConstStatusJson.SERVICE_UNAVAILABLE, ConstMessagesJson.OAUTH_PROVIDER_NOT_CONFIGURED, 'not_configured'],
            ['disabled', ConstStatusJson.NOT_FOUND, ConstMessagesJson.OAUTH_PROVIDER_DISABLED, 'disabled'],
            ['unknown_provider', ConstStatusJson.NOT_FOUND, ConstMessagesJson.OAUTH_PROVIDER_UNKNOWN, 'unknown_provider'],
            ['invalid_client_state', ConstStatusJson.VALIDATIONS, ConstMessagesJson.OAUTH_INVALID_CLIENT_STATE, 'invalid_client_state'],
            ['identity_in_use', ConstStatusJson.CONFLICT, ConstMessagesJson.OAUTH_IDENTITY_IN_USE, 'identity_in_use'],
            ['provider_already_linked', ConstStatusJson.CONFLICT, ConstMessagesJson.OAUTH_PROVIDER_ALREADY_LINKED, 'provider_already_linked'],
            ['account_disabled', ConstStatusJson.FORBIDDEN, ConstMessagesJson.OAUTH_ACCOUNT_DISABLED, 'account_disabled'],
        ];
        for (const [code, status, key, reason] of provider) {
            expect(await answer(new OAuthError(code as any, 'x'), OAUTH_PROVIDER_RULES))
                .toEqual({ kind: 'message', status, message: getMessage(key), data: { reason } });
        }
        const account: [string, string, string, string | null][] = [
            ['invalid_code', ConstStatusJson.UNAUTHORIZED, ConstMessagesJson.OAUTH_INVALID_CODE, 'invalid_code'],
            ['account_not_found', ConstStatusJson.UNAUTHORIZED, ConstMessagesJson.INVALID_TOKEN, 'account_not_found'],
            ['link_session_mismatch', ConstStatusJson.FORBIDDEN, ConstMessagesJson.OAUTH_LINK_SESSION_MISMATCH, 'link_session_mismatch'],
            ['not_linked', ConstStatusJson.NOT_FOUND, ConstMessagesJson.OAUTH_NOT_LINKED, 'not_linked'],
            ['last_login_method', ConstStatusJson.CONFLICT, ConstMessagesJson.OAUTH_LAST_LOGIN_METHOD, 'last_login_method'],
        ];
        for (const [code, status, key, reason] of account) {
            expect(await answer(new OAuthAccountError(code as any, 'x'), OAUTH_ACCOUNT_RULES))
                .toEqual({ kind: 'message', status, message: getMessage(key), data: { reason } });
        }
        // A missing body field is a validation error (its field codes travel in data.errors)
        expect(await answer(new OAuthAccountError('required_fields', 'x'), OAUTH_ACCOUNT_RULES))
            .toEqual({ kind: 'key', status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.REQUIRED_FIELDS });
        // Each table knows only its own class
        expect(await answer(new OAuthError('disabled', 'x'), OAUTH_ACCOUNT_RULES)).toBeNull();
    });

    it('DOCUMENT_RULES, EMAIL_RULES and USER_RULES', async () => {
        const cases: [Error, RuleTable, string, string][] = [
            [new DocumentRuleError('file_required', 'x'), DOCUMENT_RULES, ConstStatusJson.VALIDATIONS, ConstMessagesJson.REQUIRED_FILE],
            [new DocumentRuleError('not_found', 'x'), DOCUMENT_RULES, ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS],
            [new DocumentRuleError('signed_url_expired', 'x'), DOCUMENT_RULES, ConstStatusJson.FORBIDDEN, ConstMessagesJson.SIGNED_URL_EXPIRED],
            [new DocumentRuleError('signed_url_invalid', 'x'), DOCUMENT_RULES, ConstStatusJson.FORBIDDEN, ConstMessagesJson.SIGNED_URL_INVALID],
            [new EmailRuleError('user_not_found', 'x'), EMAIL_RULES, ConstStatusJson.NOT_FOUND, ConstMessagesJson.EMAIL_NOT_EXISTS_ERROR],
            [new EmailRuleError('no_recipients', 'x'), EMAIL_RULES, ConstStatusJson.NOT_FOUND, ConstMessagesJson.THERE_ARE_NOT_INFO],
            [new UserRuleError('invalid_token', 'x'), USER_RULES, ConstStatusJson.UNAUTHORIZED, ConstMessagesJson.INVALID_TOKEN],
            [new UserRuleError('not_found', 'x'), USER_RULES, ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS],
            [new UserRuleError('unknown_role', 'x'), USER_RULES, ConstStatusJson.VALIDATIONS, ConstMessagesJson.UNKNOWN_ROLE],
            [new UserRuleError('role_forbidden', 'x'), USER_RULES, ConstStatusJson.FORBIDDEN, ConstMessagesJson.ROLE_RULE_FORBIDDEN],
        ];
        for (const [error, table, status, key] of cases) {
            expect(await answer(error, table)).toEqual({ kind: 'key', status, key });
        }
    });

    it('the errors are rule errors with their code and the name of their class', () => {
        const locked = new AuthRuleError('account_locked', 'locked', 60);
        expect(locked).toBeInstanceOf(RuleError);
        expect(locked.retryAfterSeconds).toBe(60);
        expect(new AuthRuleError('invalid_token', 'x').retryAfterSeconds).toBeNull();
        const oauth = new OAuthError('access_denied', 'cancelled');
        expect(oauth).toBeInstanceOf(RuleError);
        expect([oauth.code, oauth.name, oauth.message]).toEqual(['access_denied', 'OAuthError', 'cancelled']);
    });
});

describe('AuthService refuses before it touches an account', () => {
    const forgotToken = JWTService.generateForgotPasswordToken('reset@example.com');
    const accountWith = (token: string | null) => ({ id: 7, email: 'reset@example.com', forgot_password_token: token });
    const service = (user: any = null) => new AuthService({ getUserByEmailParam: async () => user } as any, {} as any, {} as any, {} as any);

    it('login, refresh, logout and the links of the emails need what they read', async () => {
        const auth = service();
        expect((await thrown(() => auth.login(noRequest, { email: 'a@example.com' }))).code).toBe('required_fields');
        expect((await thrown(() => auth.login(noRequest, { password: 'x' }))).code).toBe('required_fields');
        expect((await thrown(() => auth.refresh('   '))).code).toBe('required_fields');
        expect((await thrown(() => auth.refresh('not-a-token'))).code).toBe('invalid_token');
        expect((await thrown(() => auth.logout(noRequest, undefined, { id: 1 } as any, null))).code).toBe('invalid_token');
        expect((await thrown(() => auth.logoutAll(noRequest, 'Bearer x', null, null))).code).toBe('invalid_token');
        expect((await thrown(() => auth.recoverAccount(noRequest, 42))).code).toBe('required_fields');
        expect((await thrown(() => auth.forgotPassword(noRequest, undefined))).code).toBe('required_fields');
        expect((await thrown(() => auth.activate('not-a-token'))).code).toBe('invalid_token');
    });

    it('an unknown consent type is refused before the password is hashed', async () => {
        const body: any = { email: 'new@example.com', password: 'plain' };
        expect((await thrown(() => service().checkRegistration(noRequest, body, 'terms'))).code).toBe('consent_type_unknown');
        expect(body.password).toBe('plain');
    });

    it('the reset link works only while it is the last one sent, and the new password follows the policy', async () => {
        expect((await thrown(() => service().resetPageUrl('not-a-token'))).code).toBe('invalid_token');
        expect((await thrown(() => service(null).resetPageUrl(forgotToken))).code).toBe('invalid_token');
        expect((await thrown(() => service(accountWith('an-older-token')).checkPasswordReset(forgotToken, 'Str0ng!Pass'))).code).toBe('invalid_token');

        const current = service(accountWith(forgotToken));
        expect(await current.resetPageUrl(forgotToken)).toContain(encodeURIComponent(forgotToken));
        const weak = await thrown(() => current.checkPasswordReset(forgotToken, 'short'));
        expect(weak.code).toBe('password_policy');
        expect(weak.message).not.toBe('');
        expect((await thrown(() => current.checkPasswordReset(forgotToken, undefined))).code).toBe('password_policy');
        expect((await current.checkPasswordReset(forgotToken, 'Str0ng!Passw0rd#2026')).id).toBe(7);
    });

    it('the reset accepts any symbol (also a Unicode one) and refuses a space as the only symbol and 129 characters', async () => {
        const current = service(accountWith(forgotToken));
        for (const accepted of ['Abc12345-', 'Ñandú2026?', 'frase Larga 9!', 'Aa1€aaaa']) {
            expect((await current.checkPasswordReset(forgotToken, accepted)).id).toBe(7);
        }
        for (const refused of ['Abc 12345 xyz', 'Abcdefg12', 'Ab1!' + 'x'.repeat(125)]) {
            expect((await thrown(() => current.checkPasswordReset(forgotToken, refused))).code).toBe('password_policy');
        }
    });

    it('the login needs a password that is not empty (the rest, in the e2e of the auth routes)', async () => {
        expect((await thrown(() => service().login(noRequest, { email: 'a@example.com', password: '' }))).code).toBe('required_fields');
    });
});

describe('OAuthLoginService: the exchange code and the unlink of a provider', () => {
    const published: any[] = [];
    const unlinked: string[] = [];
    const build = (user: any, identities: any[], ticket: any = null) => new OAuthLoginService(
        { findById: async () => user } as any,
        { listForUser: async () => identities, unlink: async (_id: string, provider: string) => { unlinked.push(provider); } } as any,
        { consume: async () => ticket } as any,
        { continueLogin: async (found: any, _rh: any, method: string, provider: string) => ({ step: 'done', data: { id: found.id, method, provider } }) } as any,
    );
    const context: any = { actorId: null, actorRole: null, ipAddress: null, requestId: null };

    beforeAll(() => {
        const { eventBus } = require('@TenshiJS/events/EventBus');
        jest.spyOn(eventBus, 'publish').mockImplementation(async (...args: any[]) => { published.push(args); });
    });
    afterAll(() => jest.restoreAllMocks());

    it('a login needs a code that works', async () => {
        const clientState = 'client-state-0123456789';
        expect((await thrown(() => build(null, []).login(undefined, noRequest, clientState))).code).toBe('required_fields');
        expect((await thrown(() => build(null, []).login('  ', noRequest, clientState))).code).toBe('required_fields');
        expect((await thrown(() => build(null, [], null).login('used-code', noRequest, clientState))).code).toBe('invalid_code');
        const user = { id: 3, is_deleted: false, account_status: 'active' };
        const ticket = { userId: '3', payload: { provider: 'google', stateHash: sha256Hex(clientState) } };
        expect(await build(user, [], ticket).login('good-code', noRequest, clientState))
            .toEqual({ step: 'done', data: { id: 3, method: 'oauth', provider: 'google' } });
    });

    it('a login needs the client_state of its start: without it, or with another one, the code does not work', async () => {
        const user = { id: 3, is_deleted: false, account_status: 'active' };
        const ticket = { userId: '3', payload: { provider: 'google', stateHash: sha256Hex('client-state-0123456789') } };
        expect((await thrown(() => build(user, [], ticket).login('good-code', noRequest, undefined))).code).toBe('invalid_code');
        expect((await thrown(() => build(user, [], ticket).login('good-code', noRequest, 'client-state-other-value'))).code).toBe('invalid_code');
        // A code without the hash of a client_state is never accepted
        expect((await thrown(() => build(user, [], { userId: '3', payload: { provider: 'google' } }).login('good-code', noRequest, 'client-state-0123456789'))).code).toBe('invalid_code');
    });

    it('never removes the only way to log in', async () => {
        expect((await thrown(() => build(null, []).unlink(1, 'google', context))).code).toBe('account_not_found');
        expect((await thrown(() => build({ id: 1, has_password: true }, [{ provider: 'github' }]).unlink(1, 'google', context))).code).toBe('not_linked');
        expect((await thrown(() => build({ id: 1, has_password: false }, [{ provider: 'google' }]).unlink(1, 'GOOGLE', context))).code).toBe('last_login_method');
        await build({ id: 1, has_password: true }, [{ provider: 'google' }]).unlink(1, 'Google', context);
        expect(unlinked).toEqual(['google']);
        expect(published.at(-1)).toEqual(['oauth.unlinked', { userId: '1', provider: 'google', context }]);
    });
});

describe('DocumentService refuses what it cannot serve', () => {
    const scope = { logicalDelete: true, filters: null };
    const file: any = { originalname: 'a.txt', buffer: Buffer.from('a'), size: 1, mimetype: 'text/plain' };
    const document: any = { id: 9, code: 'doc 9', extension: 'pdf', file_name: 'key-9', is_public: false };
    const service = (found: any) => new DocumentService({ findById: async () => found, findByCode: async () => found } as any);
    const form = (withFile: any) => ({ file: withFile, fields: '{}', toDocument: () => ({}) as any });

    it('a form needs a file, and the document must exist', async () => {
        expect((await thrown(() => service(null).create(form(undefined), null))).code).toBe('file_required');
        expect((await thrown(() => service(null).replace(9, form(undefined), scope))).code).toBe('file_required');
        expect((await thrown(() => service(null).replace(9, form(file), scope))).code).toBe('not_found');
        expect((await thrown(() => service(null).byCode('x', scope))).code).toBe('not_found');
        expect((await thrown(() => service(null).fileToSend(9, scope, true))).code).toBe('not_found');
        expect((await thrown(() => service(null).signedLink(9, scope))).code).toBe('not_found');
    });

    it('a ranged request is streamed by the app, with a safe download name', async () => {
        const answer = await service({ ...document }).fileToSend(9, scope, true);
        expect('send' in answer && answer.send).toEqual(expect.objectContaining({ key: 'key-9', downloadName: 'doc_9.pdf', contentType: 'application/pdf' }));
    });

    it('a signed address: malformed, expired, or of a document that no longer exists', async () => {
        expect((await thrown(() => service(document).signedFile('nope'))).code).toBe('signed_url_invalid');
        const old = createSignedDownload(9, 1, new Date(Date.now() - 3_600_000));
        expect((await thrown(() => service(document).signedFile(old.token))).code).toBe('signed_url_expired');
        const fresh = createSignedDownload(9, 5);
        expect((await thrown(() => service(null).signedFile(fresh.token))).code).toBe('not_found');
        expect(await service({ ...document }).signedFile(fresh.token)).toEqual(expect.objectContaining({ key: 'key-9', downloadName: 'doc_9.pdf' }));
    });
});

describe('UserEmailService and UserService', () => {
    afterEach(() => jest.restoreAllMocks());

    it('sends to the user of an email, or to every match, and counts what the transport accepted', async () => {
        const sends = jest.spyOn(EmailService.prototype, 'sendEmail').mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValue(true);
        const ana = { email: 'ana@example.com', first_name: 'Ana', last_name: 'Mora', language: 'en' };
        const ben = { email: 'ben@example.com', first_name: 'Ben', last_name: 'Ruiz', language: 'es' };
        const message = { subject: 'Hello', body: 'Text' };

        const nobody = new UserEmailService({ getUserByEmailParam: async () => null, findAll: async () => null } as any);
        expect((await thrown(() => nobody.sendToUser('x@example.com', message))).code).toBe('user_not_found');
        expect((await thrown(() => nobody.sendToMatching(true, null, message))).code).toBe('no_recipients');
        const empty = new UserEmailService({ findAll: async () => [] } as any);
        expect((await thrown(() => empty.sendToMatching(true, null, message))).code).toBe('no_recipients');

        const two = new UserEmailService({ getUserByEmailParam: async () => ana, findAll: async () => [ana, ben] } as any);
        expect(await two.sendToMatching(true, null, message)).toEqual({ recipients: 2, sent: 1 });
        await two.sendToUser('ana@example.com', message);
        expect(sends).toHaveBeenCalledTimes(3);
        expect(sends.mock.calls[2][0]).toEqual(expect.objectContaining({ toMail: 'ana@example.com', subject: 'Hello' }));
    });

    it('an edit without a JWT is refused', async () => {
        const accounts = new UserService({} as any, {} as any, {} as any);
        expect((await thrown(() => accounts.update(noRequest, null, undefined, {}, { logicalDelete: true, filters: null }))).code).toBe('invalid_token');
    });
});
