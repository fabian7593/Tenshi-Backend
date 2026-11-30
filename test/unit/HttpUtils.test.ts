import { Request } from 'express';
import {
    errorReferenceText, getIpAddress, isPrivateOrUnknownIp, maskSecretsForLog, maskUrlSecrets, newErrorReference
} from '@TenshiJS/utils/httpUtils';
import { safeEqual, verifyPassword, verifyPasswordAgainstDummy, hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { signAccessToken } from '../support/http';

describe('httpUtils', () => {
    const jwt = signAccessToken();

    it('masks tokens in URLs before they are logged', () => {
        expect(maskUrlSecrets(`/refresh_token/${jwt}`)).toBe('/refresh_token/***');
        expect(maskUrlSecrets('/confirmation_register/abc.def.ghi?x=1')).toBe('/confirmation_register/***?x=1');
        expect(maskUrlSecrets('/reset_password/tok')).toBe('/reset_password/***');
        expect(maskUrlSecrets('/user/get?token=abc&id=2')).toBe('/user/get?token=***&id=2');
        expect(maskUrlSecrets('/x?api_key=secret&password=p')).toBe('/x?api_key=***&password=***');
        expect(maskUrlSecrets('')).toBe('');
    });

    it('masks secrets in log texts', () => {
        const hash = '$2b$10$' + 'a'.repeat(53);
        const text = `token ${jwt} hash ${hash} password=Secret1! "refresh_token":"abc" Bearer xyz https://host.example.com/path?api_key=1`;
        const masked = maskSecretsForLog(text);
        expect(masked).not.toContain(jwt);
        expect(masked).not.toContain(hash);
        expect(masked).not.toContain('Secret1!');
        expect(masked).toContain('password=***');
        expect(masked).toContain('"refresh_token":"***');
        expect(masked).toContain('Bearer ***');
        expect(masked).toContain('https://host.example.com/…');
        expect(masked).not.toContain('api_key=1');
        expect(maskSecretsForLog('https://example.com/')).toBe('https://example.com/');
        expect(maskSecretsForLog(42 as any)).toBe(42);
    });

    it('builds readable error references', () => {
        const reference = newErrorReference();
        expect(reference).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
        expect(newErrorReference()).not.toBe(reference);
        expect(errorReferenceText('ABC')).toBe('Error reference: ABC');
    });

    it('recognizes addresses that are not public clients', () => {
        for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.1.1', 'fd00::1', 'fe80::1', 'unknown_ip', '', null, undefined]) {
            expect(isPrivateOrUnknownIp(ip as any)).toBe(true);
        }
        for (const ip of ['203.0.113.5', '8.8.8.8', '172.32.0.1', '2001:db8::1']) {
            expect(isPrivateOrUnknownIp(ip)).toBe(false);
        }
    });

    it('reads the client IP from req.ip first (the trust proxy setting decides it)', () => {
        expect(getIpAddress({ ip: '203.0.113.1', headers: { 'x-forwarded-for': '1.1.1.1' } } as unknown as Request)).toBe('203.0.113.1');
        expect(getIpAddress({ headers: { 'x-forwarded-for': ['198.51.100.1'] } } as unknown as Request)).toBe('198.51.100.1');
        expect(getIpAddress({ headers: {}, socket: { remoteAddress: '::1' } } as unknown as Request)).toBe('::1');
        expect(getIpAddress({ headers: {} } as unknown as Request)).toBe('unknown_ip');
    });
});

describe('encryptionUtils', () => {
    it('compares secrets in constant time', () => {
        expect(safeEqual('abc', 'abc')).toBe(true);
        expect(safeEqual('abc', 'abd')).toBe(false);
        expect(safeEqual('abc', 'abcd')).toBe(false);
        expect(safeEqual(null, 'abc')).toBe(false);
        expect(safeEqual(undefined, undefined)).toBe(false);
    });

    it('verifies passwords and never accepts missing hashes', async () => {
        const hash = await hashPassword('Valid#Pass1');
        expect(await verifyPassword('Valid#Pass1', hash)).toBe(true);
        expect(await verifyPassword('wrong', hash)).toBe(false);
        expect(await verifyPassword('x', '')).toBe(false);
        expect(await verifyPassword(undefined as any, hash)).toBe(false);
        expect(await verifyPasswordAgainstDummy('anything')).toBe(false);
    });
});
