import { base32Decode, base32Encode } from '@TenshiJS/security/Base32';
import { hotp, otpauthUri, timeStep, totp, verifyTotp, generateTotpSecret, TotpAlgorithm } from '@TenshiJS/security/Totp';

/*
    The test vectors of the RFCs: if these pass, the codes are the ones every authenticator app makes.
*/

describe('Base32 (RFC 4648)', () => {
    it.each([
        ['', ''], ['f', 'MY'], ['fo', 'MZXQ'], ['foo', 'MZXW6'], ['foob', 'MZXW6YQ'], ['fooba', 'MZXW6YTB'], ['foobar', 'MZXW6YTBOI'],
    ])('encodes %p as %p (without padding) and back', (plain, encoded) => {
        expect(base32Encode(Buffer.from(plain))).toBe(encoded);
        expect(base32Decode(encoded).toString()).toBe(plain);
    });

    it('accepts padding, spaces, dashes and lower case, and refuses other characters', () => {
        expect(base32Decode('mzxw 6ytb-oi======').toString()).toBe('foobar');
        expect(() => base32Decode('MZXW1')).toThrow(/Invalid Base32 character "1"/);
    });
});

describe('HOTP (RFC 4226, appendix D)', () => {
    const secret = Buffer.from('12345678901234567890');
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];

    it.each(expected.map((code, counter) => [counter, code]))('counter %p gives %p', (counter, code) => {
        expect(hotp(secret, counter as number)).toBe(code);
    });

    it('refuses a negative or non-integer counter', () => {
        expect(() => hotp(secret, -1)).toThrow(/positive integer/);
        expect(() => hotp(secret, 1.5)).toThrow(/positive integer/);
    });
});

describe('TOTP (RFC 6238, appendix B)', () => {
    const seeds: Record<TotpAlgorithm, Buffer> = {
        sha1: Buffer.from('12345678901234567890'),
        sha256: Buffer.from('12345678901234567890123456789012'),
        sha512: Buffer.from('1234567890123456789012345678901234567890123456789012345678901234'),
    };
    const vectors: Array<[number, string, TotpAlgorithm]> = [
        [59, '94287082', 'sha1'], [59, '46119246', 'sha256'], [59, '90693936', 'sha512'],
        [1111111109, '07081804', 'sha1'], [1111111109, '68084774', 'sha256'], [1111111109, '25091201', 'sha512'],
        [1111111111, '14050471', 'sha1'], [1111111111, '67062674', 'sha256'], [1111111111, '99943326', 'sha512'],
        [1234567890, '89005924', 'sha1'], [1234567890, '91819424', 'sha256'], [1234567890, '93441116', 'sha512'],
        [2000000000, '69279037', 'sha1'], [2000000000, '90698825', 'sha256'], [2000000000, '38618901', 'sha512'],
        [20000000000, '65353130', 'sha1'], [20000000000, '77737706', 'sha256'], [20000000000, '47863826', 'sha512'],
    ];

    it.each(vectors)('at %p seconds the code is %p (%s)', (seconds, code, algorithm) => {
        expect(totp(seeds[algorithm], seconds, { digits: 8, algorithm })).toBe(code);
    });
});

describe('verifyTotp: window of ±1 step and no reuse', () => {
    const secret = Buffer.from('12345678901234567890');
    const now = 1_700_000_000;

    it('accepts the current, the previous and the next code, and answers the step it matched', () => {
        const step = timeStep(now);
        expect(verifyTotp(secret, totp(secret, now), { unixSeconds: now })).toBe(step);
        expect(verifyTotp(secret, totp(secret, now - 30), { unixSeconds: now })).toBe(step - 1);
        expect(verifyTotp(secret, totp(secret, now + 30), { unixSeconds: now })).toBe(step + 1);
    });

    it('refuses codes two steps away, wrong codes and malformed input', () => {
        expect(verifyTotp(secret, totp(secret, now - 60), { unixSeconds: now })).toBeNull();
        expect(verifyTotp(secret, totp(secret, now + 60), { unixSeconds: now })).toBeNull();
        const wrong = String((Number(totp(secret, now)) + 1) % 1_000_000).padStart(6, '0');
        expect(verifyTotp(secret, wrong, { unixSeconds: now, window: 0 })).toBeNull();
        expect(verifyTotp(secret, '12a456', { unixSeconds: now })).toBeNull();
        expect(verifyTotp(secret, '', { unixSeconds: now })).toBeNull();
    });

    it('accepts spaces inside the code (people type "123 456")', () => {
        const code = totp(secret, now);
        expect(verifyTotp(secret, `${code.slice(0, 3)} ${code.slice(3)}`, { unixSeconds: now })).toBe(timeStep(now));
    });

    it('never accepts the same step (or an older one) twice', () => {
        const step = timeStep(now);
        const code = totp(secret, now);
        expect(verifyTotp(secret, code, { unixSeconds: now, lastUsedStep: step })).toBeNull();
        expect(verifyTotp(secret, totp(secret, now - 30), { unixSeconds: now, lastUsedStep: step })).toBeNull();
        // The next code is still good
        expect(verifyTotp(secret, totp(secret, now + 30), { unixSeconds: now, lastUsedStep: step })).toBe(step + 1);
    });
});

describe('otpauth URI and secrets', () => {
    it('builds the Key Uri Format the authenticator apps read', () => {
        const secret = Buffer.from('12345678901234567890');
        const uri = otpauthUri({ issuer: 'Tenshi Test', account: 'ana@example.com', secret });
        expect(uri.startsWith('otpauth://totp/Tenshi%20Test:ana%40example.com?')).toBe(true);
        const params = new URL(uri.replace('otpauth://', 'https://')).searchParams;
        expect(params.get('secret')).toBe(base32Encode(secret));
        expect(params.get('issuer')).toBe('Tenshi Test');
        expect(params.get('algorithm')).toBe('SHA1');
        expect(params.get('digits')).toBe('6');
        expect(params.get('period')).toBe('30');
        expect(otpauthUri({ issuer: '', account: 'x', secret })).toContain('issuer=Tenshi');
    });

    it('creates random secrets of 20 bytes', () => {
        const a = generateTotpSecret();
        const b = generateTotpSecret();
        expect(a).toHaveLength(20);
        expect(a.equals(b)).toBe(false);
    });
});
