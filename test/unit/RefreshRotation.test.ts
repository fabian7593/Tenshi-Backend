import ConfigManager, { normalizeAuthConfig, normalizeConfig } from '@TenshiJS/config/ConfigManager';
import JWTService from '@TenshiJS/helpers/JWT';
import { eventBus } from '@TenshiJS/events/EventBus';
import { authAdvice } from '@TenshiJS/config/ConfigCheck';
import { UserDTO } from '@TenshiJS/builtin/user';
import { AuthService } from '@TenshiJS/builtin/auth/services/AuthService';
import { AccountStatusEnum } from '@TenshiJS/enums/AccountStatusEnum';

/*
    Refresh token rotation without a database: the decisions of AuthService.refresh (rotated, reused, closed,
    rotation off), the settings and their advice, and the refresh tokens being different every time.
*/

const config = ConfigManager.getInstance().getConfig();
const user = { id: 7, email: 'rot@example.com', role_code: 'CUSTOMER', user_name: null, account_status: AccountStatusEnum.Active, is_active_from_email: true };

/** An AuthService whose sessions say [outcome] and [open]; [calls] records what it was asked. */
function serviceWith(outcome: 'rotated' | 'reused' | 'closed' | 'grace', open: boolean, calls: string[]) {
    const users: any = { findById: async () => user };
    const sessions: any = {
        rotateRefreshToken: async (...args: unknown[]) => { calls.push(`rotate:${args[0]}`); return outcome === 'grace' ? { result: 'grace', successor: 'same-successor' } : { result: outcome }; },
        isOpen: async () => { calls.push('isOpen'); return open; },
        endReasonOf: async () => null,
        touch: async () => { calls.push('touch'); },
    };
    return new AuthService(users, sessions, {} as any, {} as any);
}

const refreshTokenOf = (sid?: string) => JWTService.generateRefreshToken({ id: 7, email: user.email, role: 'CUSTOMER', ...(sid ? { sid } : {}) });

describe('AuthService.refresh with rotation', () => {
    beforeEach(() => { config.JWT.REFRESH_TOKEN.ROTATE = true; });
    afterAll(() => { config.JWT.REFRESH_TOKEN.ROTATE = true; });

    it('rotated: a new access token and a new refresh token of the same session', async () => {
        const calls: string[] = [];
        const result = await serviceWith('rotated', true, calls).refresh(refreshTokenOf('sid-1'));
        expect(calls).toEqual(['rotate:sid-1']);
        expect(result.accessToken).toEqual(expect.any(String));
        expect(result.refreshToken).toEqual(expect.any(String));
        expect(JWTService.verifyRefreshToken(result.refreshToken!)?.sid).toBe('sid-1');
    });

    it('reused: 401, and the event of the revoked session says why', async () => {
        const seen: any[] = [];
        const off = eventBus.on('session.revoked', async (event: any) => { seen.push(event); }, { name: 'rotation-test' });
        await expect(serviceWith('reused', true, []).refresh(refreshTokenOf('sid-2'))).rejects.toMatchObject({ code: 'invalid_token' });
        off();
        expect(seen).toEqual([expect.objectContaining({ userId: '7', sessionId: 'sid-2', reason: 'refresh_token_reused' })]);
    });

    it('grace: a second refresh of the token just replaced gets the same successor and a new access token', async () => {
        const result = await serviceWith('grace', true, []).refresh(refreshTokenOf('sid-6'));
        expect(result.refreshToken).toBe('same-successor');
        expect(result.accessToken).toEqual(expect.any(String));
    });

    it('closed: 401 without an event', async () => {
        await expect(serviceWith('closed', false, []).refresh(refreshTokenOf('sid-3'))).rejects.toMatchObject({ code: 'invalid_token' });
    });

    it('a token without a session (before 2.0) is not rotated: it gets an access token only', async () => {
        const calls: string[] = [];
        const result = await serviceWith('rotated', true, calls).refresh(refreshTokenOf());
        expect(calls).toEqual([]);
        expect(result.refreshToken).toBeNull();
    });
});

describe('AuthService.refresh with rotation off (apps that do not save the new token)', () => {
    beforeEach(() => { config.JWT.REFRESH_TOKEN.ROTATE = false; });
    afterAll(() => { config.JWT.REFRESH_TOKEN.ROTATE = true; });

    it('an open session: an access token, the same refresh token, the activity written', async () => {
        const calls: string[] = [];
        const result = await serviceWith('rotated', true, calls).refresh(refreshTokenOf('sid-4'));
        expect(calls).toEqual(['isOpen', 'touch']);
        expect(result.refreshToken).toBeNull();
    });

    it('a closed session is refused', async () => {
        await expect(serviceWith('rotated', false, []).refresh(refreshTokenOf('sid-5'))).rejects.toMatchObject({ code: 'invalid_token' });
    });
});

describe('refresh tokens, answers and settings', () => {
    it('two refresh tokens of the same user in the same second are different (the jti)', () => {
        const claims = { id: 7, email: 'rot@example.com', role: 'CUSTOMER', sid: 'same' };
        expect(JWTService.generateRefreshToken(claims)).not.toBe(JWTService.generateRefreshToken(claims));
    });

    it('the answer has the refresh token only when there is one', () => {
        const dto = new UserDTO({ body: {} } as any);
        expect(dto.refreshToResponse('a')).toEqual({ access_token: 'a' });
        expect(dto.refreshToResponse('a', 'r')).toEqual({ access_token: 'a', refresh_token: 'r' });
    });

    it('the defaults: ROTATE on, the route of 1.x off', () => {
        const fresh = normalizeConfig({});
        expect(fresh.JWT.REFRESH_TOKEN.ROTATE).toBe(true);
        expect(fresh.AUTH.LEGACY_GET_REFRESH).toBe(false);
        expect(normalizeConfig({ JWT: { REFRESH_TOKEN: { ROTATE: false } } }).JWT.REFRESH_TOKEN.ROTATE).toBe(false);
        expect(normalizeAuthConfig({ LEGACY_GET_REFRESH: true }).LEGACY_GET_REFRESH).toBe(true);
        // The grace window of a refresh at the same moment: 10 seconds, at most 60, 0 = strict
        expect(fresh.JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS).toBe(10);
        expect(normalizeConfig({ JWT: { REFRESH_TOKEN: { REUSE_GRACE_SECONDS: 0 } } }).JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS).toBe(0);
        expect(normalizeConfig({ JWT: { REFRESH_TOKEN: { REUSE_GRACE_SECONDS: 500 } } }).JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS).toBe(60);
        expect(normalizeConfig({ JWT: { REFRESH_TOKEN: { REUSE_GRACE_SECONDS: -3 } } }).JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS).toBe(10);
        expect(normalizeAuthConfig({ LEGACY_GET_REFRESH: false }).LEGACY_GET_REFRESH).toBe(false);
        expect(normalizeAuthConfig({ LEGACY_GET_REFRESH: 'false' }).LEGACY_GET_REFRESH).toBe(false);
        expect(normalizeAuthConfig(undefined).LEGACY_GET_REFRESH).toBe(false);
        expect(normalizeConfig({ JWT: { REFRESH_TOKEN: { ROTATE: true } } }).JWT.REFRESH_TOKEN.ROTATE).toBe(true);
    });

    it('config check warns when rotation is off, and the legacy route is on in production', () => {
        const base = normalizeConfig({ JWT: { REFRESH_TOKEN: { ROTATE: false } }, AUTH: { LEGACY_GET_REFRESH: true } });
        expect(authAdvice(base, false).map(text => text.split(' ')[0])).toEqual(['JWT.REFRESH_TOKEN.ROTATE']);
        expect(authAdvice(base, true).map(text => text.split(' ')[0])).toEqual(['JWT.REFRESH_TOKEN.ROTATE', 'AUTH.LEGACY_GET_REFRESH']);
        // The defaults warn about nothing
        expect(authAdvice(normalizeConfig({}), true)).toEqual([]);
        const safe = normalizeConfig({ JWT: { REFRESH_TOKEN: { ROTATE: true } }, AUTH: { LEGACY_GET_REFRESH: false } });
        expect(authAdvice(safe, true)).toEqual([]);
        // A configuration read without sections (never happens after normalizeConfig) does not break the advice
        expect(authAdvice({} as any, true)).toHaveLength(1);
    });
});
