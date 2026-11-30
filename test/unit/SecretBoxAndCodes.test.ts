import { SecretBox, SecretBoxError } from '@TenshiJS/security/SecretBox';
import { generateRecoveryCode, generateRecoveryCodes, hashRecoveryCode, looksLikeRecoveryCode, normalizeRecoveryCode } from '@TenshiJS/security/RecoveryCodes';
import { randomToken, sha256Base64Url, sha256Hex } from '@TenshiJS/security/randomTokens';
import { createPkcePair } from '@TenshiJS/oauth/Pkce';

describe('SecretBox (AES-256-GCM)', () => {
    const box = new SecretBox('a-test-key-that-is-long-enough-for-aes-256');
    const secret = Buffer.from('12345678901234567890');

    it('encrypts to a different text each time and decrypts back', () => {
        const first = box.encrypt(secret, 'tenshi:two_factor:user-1');
        const second = box.encrypt(secret, 'tenshi:two_factor:user-1');
        expect(first).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
        expect(first).not.toBe(second);
        expect(first).not.toContain(secret.toString('base64url'));
        expect(box.decrypt(first, 'tenshi:two_factor:user-1').equals(secret)).toBe(true);
        // Fits the users.two_factor_secret column
        expect(first.length).toBeLessThan(250);
    });

    it('refuses another owner, another key and a changed value', () => {
        const stored = box.encrypt(secret, 'tenshi:two_factor:user-1');
        expect(() => box.decrypt(stored, 'tenshi:two_factor:user-2')).toThrow(SecretBoxError);
        expect(() => new SecretBox('another-key-also-long-enough-for-the-test').decrypt(stored, 'tenshi:two_factor:user-1')).toThrow(/cannot be decrypted/);
        const parts = stored.split('.');
        parts[3] = Buffer.from('changed!').toString('base64url');
        expect(() => box.decrypt(parts.join('.'), 'tenshi:two_factor:user-1')).toThrow(SecretBoxError);
        expect(() => box.decrypt('not-a-stored-secret', 'x')).toThrow(/unknown format/);
    });

    it('needs a key, and says which one to set', () => {
        expect(() => new SecretBox('')).toThrow(/TWO_FACTOR\.ENCRYPTION_KEY/);
    });
});

describe('recovery codes', () => {
    it('are 12 characters of an alphabet without look-alikes, in groups of 4', () => {
        const code = generateRecoveryCode();
        expect(code).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
        expect(code).not.toMatch(/[01ILO]/);
    });

    it('are all different, and the hash does not care about case, spaces or dashes', () => {
        const codes = generateRecoveryCodes(10);
        expect(new Set(codes).size).toBe(10);
        const [code] = codes;
        expect(hashRecoveryCode(code)).toBe(hashRecoveryCode(code.toLowerCase().replace(/-/g, ' ')));
        expect(hashRecoveryCode(code)).toMatch(/^[0-9a-f]{64}$/);
        expect(normalizeRecoveryCode(' ab-cd ')).toBe('ABCD');
        expect(looksLikeRecoveryCode(code)).toBe(true);
        expect(looksLikeRecoveryCode('123456')).toBe(false);
        expect(generateRecoveryCodes(0)).toHaveLength(1);
    });
});

describe('random tokens and PKCE', () => {
    it('makes 256-bit base64url tokens and SHA-256 hashes', () => {
        expect(randomToken()).toMatch(/^[\w-]{43}$/);
        expect(randomToken()).not.toBe(randomToken());
        expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    });

    it('builds the S256 challenge of RFC 7636 (appendix B)', () => {
        expect(sha256Base64Url('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
        const pair = createPkcePair();
        expect(pair.method).toBe('S256');
        expect(pair.verifier.length).toBeGreaterThanOrEqual(43);
        expect(pair.challenge).toBe(sha256Base64Url(pair.verifier));
    });
});
