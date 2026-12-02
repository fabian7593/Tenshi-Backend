import { eventBus } from '@TenshiJS/events/EventBus';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { sha256Hex } from '@TenshiJS/security/randomTokens';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import * as nodeCache from '@TenshiJS/utils/nodeCacheUtils';
import * as logs from '@TenshiJS/utils/logsUtils';
import * as transaction from '@TenshiJS/persistance/Transaction';
import { AccountService } from '@TenshiJS/builtin/user/services/AccountService';
import { EmailChangeService } from '@TenshiJS/builtin/user/services/EmailChangeService';

/*
    EmailChangeService without a database: the refusals of the request, the checks of the link (empty token, a pending
    address that expired or is gone), a duplicate that the unique index of the email catches, and any other error that
    goes on. The whole flow with the database is in test/e2e/EmailChange.e2e.test.ts.
*/

const PASSWORD = 'Current#Pass1';
const reqHandler: any = { getResponse: () => ({ locals: {} }) };
const jwt: any = { id: '7', role: 'CUSTOMER', sid: 's1' };

async function thrown(work: () => Promise<unknown>): Promise<any> {
    try { await work(); } catch (error) { return error; }
    throw new Error('it did not throw');
}

describe('EmailChangeService', () => {
    let user: any;
    let users: any;
    let sessions: any;
    let service: EmailChangeService;
    let sent: any[];

    beforeAll(async () => {
        user = { id: '7', first_name: 'Ana', last_name: 'Ejemplo', email: 'ana@example.com', language: null, password: await hashPassword(PASSWORD) };
    });

    beforeEach(() => {
        users = {
            findById: jest.fn(async () => user),
            update: jest.fn(async () => user),
            emailInUse: jest.fn(async () => false),
            getByPendingEmailTokenHash: jest.fn(async () => null),
            withManager: jest.fn(function (this: any) { return this; }),
        };
        sessions = { endAllOf: jest.fn(async () => ['s1']), withManager: jest.fn(function (this: any) { return this; }) };
        const lock: any = { check: jest.fn(async () => ({ locked: false, retryAfterSeconds: null })), registerFailure: jest.fn(async () => undefined) };
        service = new EmailChangeService(users, sessions, new AccountService(users, sessions, lock));
        sent = [];
        jest.spyOn(eventBus, 'publish').mockResolvedValue(undefined as any);
        jest.spyOn(logs, 'insertLogTracking').mockResolvedValue(undefined as any);
        jest.spyOn(nodeCache, 'markSessionsEnded').mockResolvedValue(undefined);
        jest.spyOn(nodeCache, 'closeSessionsSignedBefore').mockResolvedValue(undefined as any);
        jest.spyOn(transaction, 'withTransaction').mockImplementation(async (work: any) => work({ fake: 'manager' }));
        jest.spyOn(EmailService, 'getInstance').mockReturnValue({ sendEmail: async (mail: any) => { sent.push(mail); return true; } } as any);
    });

    afterEach(() => jest.restoreAllMocks());

    describe('request', () => {
        it('needs a text email and the current password', async () => {
            for (const body of [undefined, {}, { new_email: 'x@example.com' }, { new_email: '  ', current_password: PASSWORD }, { new_email: 5, current_password: PASSWORD }, { new_email: 'x@example.com', current_password: '' }]) {
                expect((await thrown(() => service.request(reqHandler, jwt, body))).code).toBe('required_fields');
            }
            expect(users.update).not.toHaveBeenCalled();
        });

        it('refuses an address that is not valid, the same one (in any case) and one in use, saving nothing', async () => {
            const invalid = await thrown(() => service.request(reqHandler, jwt, { new_email: 'not-an-email', current_password: PASSWORD }));
            expect(invalid.code).toBe('invalid_email');
            expect(invalid.field).toBe('new_email');
            expect((await thrown(() => service.request(reqHandler, jwt, { new_email: 'ANA@example.com', current_password: PASSWORD }))).code).toBe('same_email');
            users.emailInUse.mockResolvedValueOnce(true);
            expect((await thrown(() => service.request(reqHandler, jwt, { new_email: 'taken@example.com', current_password: PASSWORD }))).code).toBe('email_in_use');
            expect(users.update).not.toHaveBeenCalled();
            expect(sent).toHaveLength(0);
        });

        it('saves only the hash of the token, sends the link to the new address and a notice to the old one (in the default language)', async () => {
            const pending = await service.request(reqHandler, jwt, { new_email: ' New@Example.COM ', current_password: PASSWORD });
            expect(pending).toBe('New@example.com');
            const saved = users.update.mock.calls[0][1];
            expect(saved.pending_email).toBe('New@example.com');
            expect(saved.pending_email_token_hash).toMatch(/^[0-9a-f]{64}$/);
            expect(saved.pending_email_expires_at.getTime()).toBeGreaterThan(Date.now());
            expect(sent.map(mail => mail.toMail)).toEqual(['New@example.com', 'ana@example.com']);
            // The button leads to the front end (EMAIL.LINKS.MODE "frontend", the default)
            const token = /confirm-email\/([A-Za-z0-9_-]+)/.exec(sent[0].message)?.[1] as string;
            expect(sha256Hex(token)).toBe(saved.pending_email_token_hash);
            expect(sent[1].message).toContain('New@example.com');
        });
    });

    describe('confirm', () => {
        const pendingUser = (extra: any = {}) => ({
            ...user, id: '7', pending_email: 'new@example.com', pending_email_expires_at: new Date(Date.now() + 60_000), ...extra,
        });

        it('an empty or unknown token, an expired link and a user without a pending address are link_invalid', async () => {
            for (const token of [undefined, null, '', '   ', 5]) {
                expect((await thrown(() => service.confirm(reqHandler, token))).code).toBe('link_invalid');
            }
            expect((await thrown(() => service.confirm(reqHandler, 'unknown'))).code).toBe('link_invalid');
            expect(users.getByPendingEmailTokenHash).toHaveBeenCalledWith(sha256Hex('unknown'));
            users.getByPendingEmailTokenHash.mockResolvedValueOnce(pendingUser({ pending_email_expires_at: new Date(Date.now() - 1) }));
            expect((await thrown(() => service.confirm(reqHandler, 'expired'))).code).toBe('link_invalid');
            users.getByPendingEmailTokenHash.mockResolvedValueOnce(pendingUser({ pending_email: null }));
            expect((await thrown(() => service.confirm(reqHandler, 'nothing'))).code).toBe('link_invalid');
            users.getByPendingEmailTokenHash.mockResolvedValueOnce(pendingUser({ pending_email_expires_at: null }));
            expect((await thrown(() => service.confirm(reqHandler, 'no-date'))).code).toBe('link_invalid');
        });

        it('changes the email, ends every session and tells the old address', async () => {
            users.getByPendingEmailTokenHash.mockResolvedValueOnce(pendingUser());
            expect(await service.confirm(reqHandler, 'good')).toBe('new@example.com');
            expect(users.update.mock.calls[0][1]).toEqual(expect.objectContaining({ email: 'new@example.com', pending_email: null, pending_email_token_hash: null, forgot_password_token: null }));
            expect(sessions.endAllOf).toHaveBeenCalledWith('7', 'email_changed', '7');
            expect(sent.map(mail => mail.toMail)).toEqual(['ana@example.com']);
        });

        it('an address taken meanwhile drops the change; a duplicate of the unique index is email_in_use; another error goes on', async () => {
            users.getByPendingEmailTokenHash.mockResolvedValueOnce(pendingUser());
            users.emailInUse.mockResolvedValueOnce(true);
            expect((await thrown(() => service.confirm(reqHandler, 'taken'))).code).toBe('email_in_use');
            expect(users.update.mock.calls[0][1]).toEqual({ pending_email: null, pending_email_token_hash: null, pending_email_expires_at: null });

            users.getByPendingEmailTokenHash.mockResolvedValueOnce(pendingUser());
            users.update.mockRejectedValueOnce(Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' }));
            expect((await thrown(() => service.confirm(reqHandler, 'race'))).code).toBe('email_in_use');
            users.getByPendingEmailTokenHash.mockResolvedValueOnce(pendingUser());
            users.update.mockRejectedValueOnce(Object.assign(new Error('Duplicate entry'), { errno: 1062 }));
            expect((await thrown(() => service.confirm(reqHandler, 'race2'))).code).toBe('email_in_use');

            users.getByPendingEmailTokenHash.mockResolvedValueOnce(pendingUser());
            users.update.mockRejectedValueOnce(new Error('the database is down'));
            expect((await thrown(() => service.confirm(reqHandler, 'down'))).message).toBe('the database is down');
        });
    });
});
