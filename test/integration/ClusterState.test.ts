import { DataSource, Like } from 'typeorm';
import { RateLimiterMySQL, RateLimiterRes } from 'rate-limiter-flexible';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { User } from '@TenshiJS/entity/User';
import UserRepository from '@TenshiJS/builtin/user/repositories/UserRepository';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import {
    blockToken, clearTokenCacheForTests, closeSessionsSignedBefore, isAccessTokenRevoked, isSessionClosed,
    isTokenBlocked, purgeExpiredRevocations, tokenHash
} from '@TenshiJS/utils/nodeCacheUtils';
import { getRateLimiter, resetRateLimitForTests, RATE_LIMIT_TABLE } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { runSetup, databaseExists, createDatabase } from '@TenshiJS/persistance/Setup';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { signAccessToken } from '../support/http';
import { describeWithDb, newRunId } from '../support/testEnv';

const run = newRunId();
const config = ConfigManager.getInstance().getConfig();
const startedAt = new Date(Date.now() - 5000);

/** What another process sees: its own empty cache, the same database. */
function asAnotherProcess() {
    clearTokenCacheForTests();
}

describeWithDb('state shared by the processes of a cluster (database)', () => {
    let dataSource: DataSource;
    let user: User;

    beforeAll(async () => {
        expect(config.JWT.REVOCATION_STORE).toBe('database');
        dataSource = await Database.getInstance(applicationEntities(config));
        const users = new UserRepository();
        user = await users.add({
            first_name: 'Cluster', last_name: run, email: `${run}-cluster@example.com`, password: await hashPassword('Valid#Pass1'),
            role_code: 'CUSTOMER', is_active_from_email: true, account_status: 'active'
        });
    });

    afterAll(async () => {
        await dataSource.query('DELETE FROM tenshi_revoked_tokens WHERE user_id LIKE ?', [`${run}%`]);
        await dataSource.query(`DELETE FROM \`${RATE_LIMIT_TABLE}\` WHERE \`key\` LIKE ?`, [`tenshi:${run}%`]);
        await dataSource.getRepository(User).delete({ email: Like(`${run}-%`) });
        await dataSource.getRepository(User).createQueryBuilder().delete()
            .where('email = :email AND created_date >= :startedAt', { email: config.SUPER_ADMIN.USER_EMAIL, startedAt }).execute();
        await Database.closeConnection();
        resetRateLimitForTests();
    });

    it('a logout in one process is seen by the others (tenshi_revoked_tokens, by hash only)', async () => {
        const token = signAccessToken({ id: user.id });
        expect(await isTokenBlocked(token)).toBe(false);
        await blockToken(`Bearer ${token}`, `${run}-${user.id}`);

        const rows = await dataSource.query('SELECT token_hash, expires_at FROM tenshi_revoked_tokens WHERE token_hash = ?', [tokenHash(token)]);
        expect(rows).toHaveLength(1);
        // Never the token itself
        const all = JSON.stringify(await dataSource.query('SELECT * FROM tenshi_revoked_tokens WHERE token_hash = ?', [tokenHash(token)]));
        expect(all).not.toContain(token.split('.')[2]);

        asAnotherProcess();
        expect(await isTokenBlocked(token)).toBe(true);
        asAnotherProcess();
        expect(await isAccessTokenRevoked(token, user.id, Math.floor(Date.now() / 1000))).toBe(true);
    });

    it('"close every session" and a password reset are seen by the others (users.sessions_valid_after)', async () => {
        const now = Math.floor(Date.now() / 1000);
        const before = signAccessToken({ id: user.id, user_name: 'before-close' }, { expiresIn: '10m' });
        asAnotherProcess();
        expect(await isAccessTokenRevoked(before, user.id, now - 10)).toBe(false);

        await closeSessionsSignedBefore(user.id, now);
        const row = await dataSource.getRepository(User).findOne({ where: { id: user.id } });
        expect(row?.sessions_valid_after).toBe(now);

        asAnotherProcess();
        expect(await isSessionClosed(user.id, now - 10)).toBe(true);
        expect(await isSessionClosed(user.id, now)).toBe(false);
        asAnotherProcess();
        expect(await isAccessTokenRevoked(before, user.id, now - 10)).toBe(true);
        expect(await isAccessTokenRevoked(signAccessToken({ id: user.id, user_name: 'after-close' }), user.id, now + 1)).toBe(false);

        // It never moves back
        await closeSessionsSignedBefore(user.id, now - 100);
        expect((await dataSource.getRepository(User).findOne({ where: { id: user.id } }))?.sessions_valid_after).toBe(now);
    });

    it('an unknown account (or a malformed id) is simply not closed', async () => {
        asAnotherProcess();
        expect(await isSessionClosed('00000000-0000-0000-0000-000000000000', 1)).toBe(false);
        expect(await isAccessTokenRevoked(signAccessToken({ id: 'not-a-uuid' }), 'not-a-uuid', 1)).toBe(false);
    });

    it('purges the revoked tokens that expired', async () => {
        await dataSource.query('INSERT INTO tenshi_revoked_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
            [tokenHash(`${run}-old`), `${run}-old`, Math.floor(Date.now() / 1000) - 60]);
        expect(await purgeExpiredRevocations(true)).toBeGreaterThanOrEqual(1);
        expect(await dataSource.query('SELECT 1 FROM tenshi_revoked_tokens WHERE token_hash = ?', [tokenHash(`${run}-old`)])).toEqual([]);
    });

    it('the database rate limiter shares its counters between processes (tenshi_rate_limits)', async () => {
        resetRateLimitForTests();
        const first = getRateLimiter(3, 60, 'database');
        expect(first).toBeInstanceOf(RateLimiterMySQL);
        const key = `${run}-203.0.113.9`;
        await first.consume(key);
        await first.consume(key);

        // Another process: a limiter of its own, the same table
        resetRateLimitForTests();
        const second = getRateLimiter(3, 60, 'database');
        expect(second).not.toBe(first);
        await second.consume(key);
        const rejected = await second.consume(key).catch(error => error);
        expect(rejected).toBeInstanceOf(RateLimiterRes);
        expect(rejected.msBeforeNext).toBeGreaterThan(0);

        const rows = await dataSource.query(`SELECT points FROM \`${RATE_LIMIT_TABLE}\` WHERE \`key\` = ?`, [`tenshi:${key}`]);
        expect(Number(rows[0].points)).toBeGreaterThanOrEqual(3);
    });

    it('npm run setup on a database that exists: migrations up to date, super admin present', async () => {
        await Database.closeConnection();
        const lines: string[] = [];
        const result = await runSetup(config, applicationEntities(config), { log: line => lines.push(line), ask: null });
        expect(result.databaseCreated).toBe(false);
        expect(result.migrationsExecuted).toEqual([]);
        expect(['created', 'exists']).toContain(result.superAdmin);
        expect(lines.join('\n')).toContain(`Database "${config.DB.NAME}" found.`);
        expect(lines.join('\n')).not.toContain(String(config.DB.PASSWORD || '\u0000'));

        expect(await databaseExists(config)).toBe(true);
        expect(await databaseExists({ ...config, DB: { ...config.DB, NAME: `${config.DB.NAME}_none_${run}` } })).toBe(false);
        // CREATE DATABASE IF NOT EXISTS of the existing database: nothing changes
        await expect(createDatabase(config)).resolves.toBeUndefined();
        await expect(createDatabase({ ...config, DB: { ...config.DB, NAME: 'bad`name' } })).rejects.toThrow('not a valid database name');

        // A database that does not exist and must not be created: a clear stop
        const missing = await runSetup({ ...config, DB: { ...config.DB, NAME: `${config.DB.NAME}_none_${run}` } }, [],
            { log: () => undefined, ask: null }, { noCreate: true }).catch(error => error);
        expect(missing.reason).toBe('missing_database');

        dataSource = await Database.getInstance(applicationEntities(config));
    });
});
