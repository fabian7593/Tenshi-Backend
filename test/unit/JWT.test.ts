import jsonwebtoken from 'jsonwebtoken';
import JWTService from '@TenshiJS/helpers/JWT';
import ConfigManager from '@TenshiJS/config/ConfigManager';

const config = ConfigManager.getInstance().getConfig();
const user = { id: 'u-1', email: 'user@example.com', role: 'CUSTOMER', user_name: 'user1' };

describe('JWTService', () => {
    it('signs and verifies access and refresh tokens with their own secrets', () => {
        const access = JWTService.generateToken(user);
        const refresh = JWTService.generateRefreshToken(user);
        expect(JWTService.verifyAccessToken(access)).toEqual(expect.objectContaining({ id: 'u-1', role: 'CUSTOMER' }));
        expect(JWTService.verifyRefreshToken(refresh)).toEqual(expect.objectContaining({ id: 'u-1', role: 'CUSTOMER' }));
        // A refresh token is not an access token and the other way round
        expect(JWTService.verifyAccessToken(refresh)).toBeNull();
        expect(JWTService.verifyRefreshToken(access)).toBeNull();
    });

    it('A6: carries the user_name claim when there is one', () => {
        const decoded: any = jsonwebtoken.decode(JWTService.generateToken(user));
        expect(decoded.user_name).toBe('user1');
        const withoutName: any = jsonwebtoken.decode(JWTService.generateToken({ id: 1, email: 'a@example.com', role: 'R' }));
        expect(withoutName.user_name).toBeUndefined();
    });

    it('copies only the claims of a verified token (never its old iat/exp)', () => {
        const old: any = { ...user, iat: 1, exp: 2 };
        const decoded: any = jsonwebtoken.decode(JWTService.generateToken(old));
        expect(decoded.iat).toBeGreaterThan(2);
        expect(decoded.exp).toBeGreaterThan(decoded.iat);
    });

    it('register and forgot tokens expire (before, the register link lived forever)', () => {
        const register: any = jsonwebtoken.decode(JWTService.generateRegisterToken(user));
        const forgot: any = jsonwebtoken.decode(JWTService.generateForgotPasswordToken('user@example.com'));
        expect(typeof register.exp).toBe('number');
        expect(typeof forgot.exp).toBe('number');
        expect(JWTService.verifyRegisterToken(JWTService.generateRegisterToken(user))?.email).toBe('user@example.com');
        expect(JWTService.verifyForgotPasswordToken(JWTService.generateForgotPasswordToken('user@example.com'))?.email).toBe('user@example.com');
    });

    it('refuses old register tokens signed without expiry (maxAge)', () => {
        const old = jsonwebtoken.sign({ ...user, iat: Math.floor(Date.now() / 1000) - 10 * 24 * 3600 }, config.JWT.REGISTER_TOKEN.SECRET_KEY);
        expect(JWTService.verifyRegisterToken(old)).toBeNull();
    });

    it('refuses expired tokens, other secrets, other algorithms and garbage', () => {
        const expired = jsonwebtoken.sign(user, config.JWT.MAIN_TOKEN.SECRET_KEY, { expiresIn: -10 });
        expect(JWTService.verifyAccessToken(expired)).toBeNull();
        expect(JWTService.verifyAccessToken(jsonwebtoken.sign(user, 'another-secret'))).toBeNull();
        expect(JWTService.verifyAccessToken(jsonwebtoken.sign(user, config.JWT.MAIN_TOKEN.SECRET_KEY, { algorithm: 'HS512' }))).toBeNull();
        const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(JSON.stringify(user)).toString('base64url');
        expect(JWTService.verifyAccessToken(`${header}.${payload}.`)).toBeNull();
        expect(JWTService.verifyAccessToken('not a token')).toBeNull();
        expect(JWTService.verifyAccessToken('')).toBeNull();
    });
});
