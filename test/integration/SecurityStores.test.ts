import { Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { AuthTicketRepository } from '@TenshiJS/security/AuthTicketRepository';
import { sha256Hex } from '@TenshiJS/security/randomTokens';
import { recordAudit } from '@TenshiJS/audit/AuditRecorder';
import { registerAuditSubscribers } from '@TenshiJS/audit/AuditSubscribers';
import { purgeOldAuditLogs } from '@TenshiJS/audit/AuditRetention';
import { eventBus } from '@TenshiJS/events/EventBus';
import { systemContext } from '@TenshiJS/events/EventContext';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { AuthTicket } from '@TenshiJS/entity/AuthTicket';
import { TwoFactorRecoveryCode } from '@TenshiJS/entity/TwoFactorRecoveryCode';
import { Consent } from '@TenshiJS/entity/Consent';
import { Log } from '@TenshiJS/entity/Log';
import RecoveryCodeRepository from '@TenshiJS/builtin/auth/repositories/RecoveryCodeRepository';
import ConsentRepository from '@TenshiJS/builtin/privacy/repositories/ConsentRepository';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const context = { actorId: `${run}-actor`, actorRole: 'ADMIN', ipAddress: '203.0.113.7', requestId: `${run}-request` };

describeWithDb('auth tickets, recovery codes, consents and audit against MariaDB', () => {
    const tickets = new AuthTicketRepository();

    beforeAll(async () => {
        await Database.getInstance(applicationEntities(config));
        await tickets.ready();
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(AuthTicket).delete({ user_id: Like(`${run}%`) });
        await ds.getRepository(TwoFactorRecoveryCode).delete({ user_id: Like(`${run}%`) });
        await ds.getRepository(Consent).delete({ user_id: Like(`${run}%`) });
        await ds.query('DELETE FROM audit_logs WHERE actor_id LIKE ? OR request_id LIKE ? OR entity_id LIKE ?', [`${run}%`, `${run}%`, `${run}%`]);
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt), class: 'AuditRecorder' });
        await Database.closeConnection();
    });

    it('a ticket is stored by hash, works once, only for its kind, and only until it expires', async () => {
        const issued = await tickets.issue('oauth_exchange', 60, { userId: `${run}-u1`, payload: { provider: 'google' } });
        const ds = await Database.getInstance();
        const row = await ds.getRepository(AuthTicket).findOne({ where: { token_hash: sha256Hex(issued.value) } });
        expect(row?.token_hash).toHaveLength(64);
        expect(JSON.stringify(row)).not.toContain(issued.value);

        expect(await tickets.findValid('oauth_exchange', issued.value)).toEqual(expect.objectContaining({ userId: `${run}-u1`, payload: { provider: 'google' } }));
        expect(await tickets.consume('two_factor_login', issued.value)).toBeNull();
        expect(await tickets.consume('oauth_exchange', issued.value)).toEqual(expect.objectContaining({ kind: 'oauth_exchange', userId: `${run}-u1` }));
        expect(await tickets.consume('oauth_exchange', issued.value)).toBeNull();
        expect(await tickets.findValid('oauth_exchange', issued.value)).toBeNull();

        const expired = await tickets.issue('oauth_state', 60, { userId: `${run}-u1` });
        await ds.query('UPDATE auth_tickets SET expires_at = ? WHERE token_hash = ?', [new Date(Date.now() - 60_000), sha256Hex(expired.value)]);
        expect(await tickets.consume('oauth_state', expired.value)).toBeNull();
        expect(await tickets.consume('oauth_state', '')).toBeNull();
        expect(await tickets.consume('oauth_state', 42 as any)).toBeNull();
        expect(await tickets.findValid('oauth_state', undefined)).toBeNull();

        // The purge job removes the expired ones
        expect(await tickets.purgeExpired(new Date())).toBeGreaterThanOrEqual(1);
        expect(await ds.getRepository(AuthTicket).count({ where: { token_hash: sha256Hex(expired.value) } })).toBe(0);
    });

    it('two requests that use the same ticket at the same time: only one wins', async () => {
        const issued = await tickets.issue('oauth_exchange', 60, { userId: `${run}-u2` });
        const results = await Promise.all([1, 2, 3, 4].map(() => tickets.consume('oauth_exchange', issued.value)));
        expect(results.filter(result => result !== null)).toHaveLength(1);
    });

    it('a 2FA challenge is burned after the maximum of wrong codes', async () => {
        const challenge = await tickets.issue('two_factor_login', 60, { userId: `${run}-u3` });
        expect(await tickets.registerFailedAttempt('two_factor_login', challenge.value, 3)).toBe(2);
        expect(await tickets.registerFailedAttempt('two_factor_login', challenge.value, 3)).toBe(1);
        expect(await tickets.registerFailedAttempt('two_factor_login', challenge.value, 3)).toBe(0);
        expect(await tickets.findValid('two_factor_login', challenge.value)).toBeNull();
        expect(await tickets.registerFailedAttempt('two_factor_login', challenge.value, 3)).toBe(0);
        expect(await tickets.registerFailedAttempt('two_factor_login', null, 3)).toBe(0);
        await tickets.deleteForUser(`${run}-u3`);
    });

    it('recovery codes are stored as hashes and each one works once (also with two requests at once)', async () => {
        const codes = new RecoveryCodeRepository();
        await codes.replaceForUser(`${run}-u4`, ['AAAA-BBBB-CCCC', 'DDDD-EEEE-FFFF']);
        const ds = await Database.getInstance();
        const stored = await ds.getRepository(TwoFactorRecoveryCode).find({ where: { user_id: `${run}-u4` } });
        expect(stored).toHaveLength(2);
        expect(JSON.stringify(stored)).not.toContain('AAAA');

        const attempts = await Promise.all([codes.useCode(`${run}-u4`, 'aaaa bbbb cccc'), codes.useCode(`${run}-u4`, 'AAAA-BBBB-CCCC')]);
        expect(attempts.filter(Boolean)).toHaveLength(1);
        expect(await codes.useCode(`${run}-u4`, 'AAAA-BBBB-CCCC')).toBe(false);
        expect(await codes.useCode(`${run}-other`, 'DDDD-EEEE-FFFF')).toBe(false);
        expect(await codes.countUnused(`${run}-u4`)).toBe(1);
        await codes.replaceForUser(`${run}-u4`, ['GGGG-HHHH-JJJJ']);
        expect(await codes.useCode(`${run}-u4`, 'DDDD-EEEE-FFFF')).toBe(false);
        await codes.deleteForUser(`${run}-u4`);
        expect(await codes.countUnused(`${run}-u4`)).toBe(0);
    });

    it('consents keep their history: granting twice adds one row, revoking sets revoked_at', async () => {
        const consents = new ConsentRepository();
        const first = await consents.grant(`${run}-u5`, { type: 'terms', version: '1' }, '203.0.113.7');
        expect((await consents.grant(`${run}-u5`, { type: 'terms', version: '1' }, null)).id).toBe(first.id);
        await consents.grant(`${run}-u5`, { type: 'marketing', version: '1' }, null);
        expect(await consents.revoke(`${run}-u5`, 'marketing')).toBe(1);
        expect(await consents.revoke(`${run}-u5`, 'marketing')).toBe(0);
        const history = await consents.listForUser(`${run}-u5`);
        expect(history.map(c => [c.type, c.revoked_at === null])).toEqual(expect.arrayContaining([['terms', true], ['marketing', false]]));
        await consents.deleteForUser(`${run}-u5`);
        expect(await consents.listForUser(`${run}-u5`)).toEqual([]);
    });

    it('the audit writes masked rows (directly and from the events), and nothing when AUDIT.ENABLED is false', async () => {
        const ds = await Database.getInstance();
        await recordAudit({ action: 'entity.updated', entity: 'User', entityId: `${run}-u6`, context,
                            changes: { email: { from: 'a@example.com', to: 'b@example.com' }, password: 'hash', two_factor_secret: 'x' } });
        const row = await ds.getRepository(AuditLog).findOne({ where: { entity_id: `${run}-u6` } });
        expect(row).toEqual(expect.objectContaining({ actor_id: context.actorId, actor_role: 'ADMIN', ip_address: '203.0.113.7', request_id: context.requestId }));
        expect(JSON.parse(String(row?.changes))).toEqual({ email: { from: 'a@example.com', to: 'b@example.com' }, password: '***', two_factor_secret: '***' });

        registerAuditSubscribers();
        await eventBus.publish('user.login_failed', { userId: `${run}-u7`, reason: 'wrong_password', context: systemContext() });
        const failed = await ds.getRepository(AuditLog).findOne({ where: { entity_id: `${run}-u7` } });
        expect(failed).toEqual(expect.objectContaining({ action: 'user.login_failed', actor_id: `${run}-u7` }));
        expect(JSON.parse(String(failed?.changes))).toEqual({ reason: 'wrong_password' });

        config.AUDIT.ENABLED = false;
        try {
            await recordAudit({ action: 'entity.created', entityId: `${run}-u8`, context });
            expect(await ds.getRepository(AuditLog).count({ where: { entity_id: `${run}-u8` } })).toBe(0);
        } finally {
            config.AUDIT.ENABLED = true;
        }

        // A huge change is cut to fit the column (never refused)
        await recordAudit({ action: 'entity.created', entityId: `${run}-u9`, context, changes: { text: 'x'.repeat(40_000) } });
        const big = await ds.getRepository(AuditLog).findOne({ where: { entity_id: `${run}-u9` } });
        expect(JSON.parse(String(big?.changes)).truncated).toBe(true);
    });

    it('an audit row that cannot be written is reported, never thrown', async () => {
        const ds = await Database.getInstance();
        const spy = jest.spyOn(ds.manager, 'getRepository').mockImplementationOnce(() => { throw new Error('the table is gone'); });
        await expect(recordAudit({ action: 'entity.created', context })).resolves.toBeUndefined();
        spy.mockRestore();
    });

    it('the retention job deletes the rows older than AUDIT.RETENTION_DAYS (0 keeps everything)', async () => {
        const ds = await Database.getInstance();
        const old = new Date(Date.now() - 400 * 24 * 3600 * 1000);
        await ds.getRepository(AuditLog).insert({ action: 'entity.created', actor_id: `${run}-old`, created_date: old });
        await ds.getRepository(AuditLog).insert({ action: 'entity.created', actor_id: `${run}-new`, created_date: new Date() });

        config.AUDIT.RETENTION_DAYS = 0;
        expect(await purgeOldAuditLogs()).toBe(0);
        config.AUDIT.RETENTION_DAYS = 365;
        expect(await purgeOldAuditLogs()).toBeGreaterThanOrEqual(1);
        expect(await ds.getRepository(AuditLog).count({ where: { actor_id: `${run}-old` } })).toBe(0);
        expect(await ds.getRepository(AuditLog).count({ where: { actor_id: `${run}-new` } })).toBe(1);
    });
});
