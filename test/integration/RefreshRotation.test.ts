import { DataSource } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { tokenHash, clearTokenCacheForTests } from '@TenshiJS/utils/nodeCacheUtils';
import UserSessionRepository from '@TenshiJS/builtin/auth/repositories/UserSessionRepository';
import { UserSessionService } from '@TenshiJS/builtin/auth/services/UserSessionService';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    against MariaDB: the rotation of the refresh token of a session (UserSessionService.rotateRefreshToken):
    the hash is kept, an old token is a reuse that closes the session, two at once end on the same successor
    inside the grace window and cannot both win outside it.
*/

const run = newRunId();
const config = ConfigManager.getInstance().getConfig();
const DAY_MS = 24 * 60 * 60 * 1000;

describeWithDb('Rotation of the refresh token of a session', () => {
    let ds: DataSource;
    const repository = new UserSessionRepository();
    const service = new UserSessionService(repository);

    beforeAll(async () => {
        ds = await Database.getInstance(applicationEntities(config));
    });

    beforeEach(() => { config.JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS = 10; });

    afterAll(async () => {
        config.JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS = 10;
        await ds.query('DELETE FROM user_sessions WHERE id LIKE ?', [`${run}%`]);
        await Database.closeConnection();
        clearTokenCacheForTests();
    });

    const open = async (id: string, hash: string | null, expiresAt: Date = new Date(Date.now() + DAY_MS)) => {
        const now = new Date();
        await repository.add({
            id, user_id: `${run}-user`, method: 'password', provider: null, two_factor: false, ip_address: '203.0.113.9', user_agent: 'jest',
            device: null, started_at: now, last_activity_at: now, expires_at: expiresAt, ended_at: null, end_reason: null, ended_by: null,
            refresh_token_hash: hash, previous_refresh_hash: null, refresh_rotated_at: null, refresh_successor: null,
        });
    };
    const row = async (id: string) => (await ds.query(
        'SELECT refresh_token_hash AS hash, previous_refresh_hash AS previous, refresh_successor AS successor, ended_at, end_reason, expires_at FROM user_sessions WHERE id = ?', [id]))[0];
    const rotate = async (id: string, presented: string, replacement: string) =>
        (await service.rotateRefreshToken(id, `${run}-user`, presented, replacement)).result;

    it('rotates: the hash of the new token replaces the old one and the session lasts as long as the new token', async () => {
        const id = `${run}-a`;
        // A minute left (one second made the test fail on a busy machine: the session had already expired)
        await open(id, tokenHash('token-1'), new Date(Date.now() + 60_000));
        expect(await rotate(id, 'token-1', 'token-2')).toBe('rotated');
        const after = await row(id);
        expect(after.hash).toBe(tokenHash('token-2'));
        expect(after.previous).toBe(tokenHash('token-1'));
        expect(after.ended_at).toBeNull();
        // JWT.REFRESH_TOKEN.EXPIRE (1 day) from now: far beyond the minute the session had left
        expect(new Date(after.expires_at).getTime()).toBeGreaterThan(Date.now() + DAY_MS / 2);
        // The successor is kept encrypted, never as text
        expect(after.successor).toMatch(/^v1\./);
        expect(after.successor).not.toContain('token-2');
    });

    it('the token just replaced answers the same successor inside the grace window, and closes the session after it', async () => {
        const id = `${run}-b`;
        await open(id, tokenHash('token-1'));
        expect(await rotate(id, 'token-1', 'token-2')).toBe('rotated');
        const again = await service.rotateRefreshToken(id, `${run}-user`, 'token-1', 'token-other');
        expect(again).toEqual({ result: 'grace', successor: 'token-2' });
        expect((await row(id)).hash).toBe(tokenHash('token-2'));
        // After the window: the session is closed with its reason
        await ds.query('UPDATE user_sessions SET refresh_rotated_at = ? WHERE id = ?', [new Date(Date.now() - 11_000), id]);
        expect(await rotate(id, 'token-1', 'token-3')).toBe('reused');
        const after = await row(id);
        expect(after.end_reason).toBe('refresh_token_reused');
        expect(after.ended_at).not.toBeNull();
        // Closed now: even the current token does not rotate
        expect(await rotate(id, 'token-2', 'token-4')).toBe('closed');
    });

    it('a token two rotations old is a reuse even inside the window', async () => {
        const id = `${run}-g`;
        await open(id, tokenHash('token-1'));
        await rotate(id, 'token-1', 'token-2');
        await rotate(id, 'token-2', 'token-3');
        expect(await rotate(id, 'token-1', 'token-x')).toBe('reused');
    });

    it('with REUSE_GRACE_SECONDS = 0 any reuse is strict, and nothing of the successor is kept', async () => {
        config.JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS = 0;
        const id = `${run}-h`;
        await open(id, tokenHash('token-1'));
        expect(await rotate(id, 'token-1', 'token-2')).toBe('rotated');
        const after = await row(id);
        expect(after.previous).toBeNull();
        expect(after.successor).toBeNull();
        expect(await rotate(id, 'token-1', 'token-3')).toBe('reused');
    });

    it('a successor that cannot be decrypted any more (the key changed) counts as a reuse', async () => {
        const id = `${run}-i`;
        await open(id, tokenHash('token-1'));
        await rotate(id, 'token-1', 'token-2');
        await ds.query("UPDATE user_sessions SET refresh_successor = 'v1.bad.bad.bad' WHERE id = ?", [id]);
        expect(await rotate(id, 'token-1', 'token-3')).toBe('reused');
    });

    it('a session without a hash is not valid: it is closed (the row stays); another user or an unknown session is closed', async () => {
        const id = `${run}-c`;
        await open(id, null);
        expect(await rotate(id, 'anything', 'token-2')).toBe('reused');
        const after = await row(id);
        expect(after.hash).toBeNull();
        expect(after.ended_at).not.toBeNull();
        expect(after.end_reason).toBe('refresh_token_reused');
        const other = `${run}-c2`;
        await open(other, tokenHash('token-1'));
        expect((await service.rotateRefreshToken(other, `${run}-other`, 'token-1', 'token-3')).result).toBe('closed');
        expect(await rotate(`${run}-nope`, 'x', 'y')).toBe('closed');
    });

    it('an expired session is closed', async () => {
        const id = `${run}-d`;
        await open(id, tokenHash('token-1'), new Date(Date.now() - 1000));
        expect(await rotate(id, 'token-1', 'token-2')).toBe('closed');
    });

    it('two refreshes at the same time inside the window: both succeed and end on the same successor', async () => {
        const id = `${run}-e`;
        await open(id, tokenHash('token-1'));
        const results = await Promise.all([
            service.rotateRefreshToken(id, `${run}-user`, 'token-1', 'token-a'),
            service.rotateRefreshToken(id, `${run}-user`, 'token-1', 'token-b'),
        ]);
        expect(results.map(item => item.result).sort()).toEqual(['grace', 'rotated']);
        const winner = ['token-a', 'token-b'][results.findIndex(item => item.result === 'rotated')];
        expect(results.find(item => item.result === 'grace')).toEqual({ result: 'grace', successor: winner });
        expect((await row(id)).end_reason).toBeNull();
    });

    it('two refreshes at the same time with grace 0: one rotates, the other is a reuse', async () => {
        config.JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS = 0;
        const id = `${run}-j`;
        await open(id, tokenHash('token-1'));
        const results = await Promise.all([
            service.rotateRefreshToken(id, `${run}-user`, 'token-1', 'token-a'),
            service.rotateRefreshToken(id, `${run}-user`, 'token-1', 'token-b'),
        ]);
        expect(results.map(item => item.result).sort()).toEqual(['reused', 'rotated']);
        expect((await row(id)).end_reason).toBe('refresh_token_reused');
    });

    it('recordRefreshToken keeps only the hash', async () => {
        const id = `${run}-f`;
        await open(id, null);
        await service.recordRefreshToken(id, 'a-refresh-token');
        expect((await row(id)).hash).toBe(tokenHash('a-refresh-token'));
    });
});
