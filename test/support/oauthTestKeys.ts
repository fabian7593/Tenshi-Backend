import { createHash, generateKeyPairSync, KeyObject, sign } from 'crypto';

/*
    Signing keys made by the test itself (never a real key of a provider), and id_tokens signed with
    them, for the unit tests of verifyIdToken and the fake OpenID Connect server of the e2e tests.
*/

export interface TestSigningKey {
    kid: string;
    privateKey: KeyObject;
    /** The public key as a JWK, as a provider publishes it in its JWKS */
    jwk: Record<string, unknown>;
}

/** A new RSA key (2048 bits) for RS256. */
export function newRsaKey(kid: string = `test-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`): TestSigningKey {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    return { kid, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' } };
}

/** A new EC key (P-256) for ES256. */
export function newEcKey(kid: string = `ec-${Date.now().toString(36)}`): TestSigningKey {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    return { kid, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'ES256' } };
}

const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** A JWT signed with [key] (RS256 for RSA keys, ES256 for EC keys), with any header and claims. */
export function signJwt(key: TestSigningKey, claims: Record<string, unknown>, header: Record<string, unknown> = {}): string {
    const isEc = key.privateKey.asymmetricKeyType === 'ec';
    const fullHeader = { alg: isEc ? 'ES256' : 'RS256', typ: 'JWT', kid: key.kid, ...header };
    const input = `${part(fullHeader)}.${part(claims)}`;
    const signature = sign('sha256', Buffer.from(input), isEc ? { key: key.privateKey, dsaEncoding: 'ieee-p1363' } : key.privateKey);
    return `${input}.${signature.toString('base64url')}`;
}

/** A JWT with alg "none" (no signature): it must always be refused. */
export function unsignedJwt(claims: Record<string, unknown>): string {
    return `${part({ alg: 'none', typ: 'JWT' })}.${part(claims)}.`;
}

/** The PKCE S256 challenge of a verifier, computed here on its own to check the app's one. */
export function pkceChallenge(verifier: string): string {
    return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}
