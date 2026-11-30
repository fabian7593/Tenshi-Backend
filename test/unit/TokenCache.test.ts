import {
    blockToken, clearTokenCacheForTests, closeSessionsSignedBefore, convertToSeconds,
    isSessionClosed, isTokenBlocked, normalizeToken
} from '@TenshiJS/utils/nodeCacheUtils';
import { signAccessToken } from '../support/http';

describe('token blacklist (logout)', () => {
    beforeEach(() => clearTokenCacheForTests());

    it('normalizes the Bearer prefix and spaces', () => {
        expect(normalizeToken('Bearer abc')).toBe('abc');
        expect(normalizeToken('bearer   abc ')).toBe('abc');
        expect(normalizeToken('  abc')).toBe('abc');
        expect(normalizeToken(undefined as any)).toBe('');
    });

    it('a token blocked with "Bearer " is also blocked without it, and the other way round', async () => {
        const token = signAccessToken();
        await blockToken(`Bearer ${token}`);
        expect(await isTokenBlocked(token)).toBe(true);
        expect(await isTokenBlocked(`Bearer ${token}`)).toBe(true);
        expect(await isTokenBlocked(`BEARER ${token}`)).toBe(true);

        const other = signAccessToken({ id: 'other' });
        await blockToken(other);
        expect(await isTokenBlocked(`Bearer ${other}`)).toBe(true);
        expect(await isTokenBlocked(signAccessToken({ id: 'third' }))).toBe(false);
    });

    it('closes the sessions signed before a moment (password reset)', async () => {
        const now = Math.floor(Date.now() / 1000);
        await closeSessionsSignedBefore('user-1', now);
        expect(await isSessionClosed('user-1', now - 5)).toBe(true);
        expect(await isSessionClosed('user-1', now)).toBe(false);
        expect(await isSessionClosed('user-2', now - 5)).toBe(false);
        expect(await isSessionClosed(null, now - 5)).toBe(false);
        expect(await isSessionClosed('user-1', undefined)).toBe(false);
    });

    it('converts expiry texts to seconds', () => {
        expect(convertToSeconds('30s')).toBe(30);
        expect(convertToSeconds('15m')).toBe(900);
        expect(convertToSeconds('2h')).toBe(7200);
        expect(convertToSeconds('1d')).toBe(86400);
        expect(convertToSeconds('weird')).toBe(360);
        expect(convertToSeconds(null as any)).toBe(360);
    });
});
