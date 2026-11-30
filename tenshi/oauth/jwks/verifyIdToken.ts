import { timingSafeEqual, verify as verifySignature } from "crypto";
import { OAuthError } from "tenshi/oauth/OAuthErrors";
import { JwksCache } from "tenshi/oauth/jwks/JwksCache";

/*
    Checks an OpenID Connect id_token (a JWT signed by the provider) before Tenshi believes who logged in:

      1. the signature, with the provider's public key (its JWKS); only asymmetric algorithms
         (RS256/384/512, ES256): "none" and HS256 are refused, so nobody can sign a token themselves;
      2. iss: the provider that issued it;
      3. aud: our CLIENT_ID (a token made for another app is refused); with several audiences, azp too;
      4. exp / iat: not expired, not from the future (60 s of clock difference allowed);
      5. nonce: the one we stored in the state of this login (a replayed token is refused);
      6. sub: the id of the person, required.

    Only crypto of Node: no JWT library is needed for this.
*/

/** Algorithm of the JWT header -> hash of crypto.verify. */
const ALGORITHMS: Readonly<Record<string, string>> = Object.freeze({
    RS256: "sha256", RS384: "sha384", RS512: "sha512", ES256: "sha256",
});

export interface IdTokenExpectations {
    /** Accepted values of "iss" */
    issuers: string[];
    /** Our CLIENT_ID */
    audience: string;
    /** The nonce stored in the state */
    nonce: string;
    /** Now in Unix seconds (tests) */
    nowSeconds?: number;
    /** Clock difference allowed, in seconds (default 60) */
    clockSkewSeconds?: number;
}

function invalid(reason: string): OAuthError {
    return new OAuthError("invalid_id_token", `The id_token is not valid: ${reason}`);
}

function decodePart(part: string, name: string): any {
    try {
        return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    } catch {
        throw invalid(`its ${name} is not JSON`);
    }
}

function sameText(a: string, b: string): boolean {
    const left = Buffer.from(String(a));
    const right = Buffer.from(String(b));
    return left.length === right.length && timingSafeEqual(left, right);
}

/** Verifies [idToken] and answers its claims. Throws OAuthError("invalid_id_token") when a check fails. */
export async function verifyIdToken(idToken: unknown, jwksUrl: string, expected: IdTokenExpectations, keys: JwksCache): Promise<Record<string, any>> {
    if (typeof idToken !== "string" || idToken.split(".").length !== 3) {
        throw invalid("the provider did not send a JWT (id_token)");
    }
    const [headerPart, payloadPart, signaturePart] = idToken.split(".");
    const header = decodePart(headerPart, "header");
    const alg = String(header?.alg ?? "");
    const hash = ALGORITHMS[alg];
    if (!hash) {
        throw invalid(`the algorithm "${alg || "none"}" is not accepted (only ${Object.keys(ALGORITHMS).join(", ")})`);
    }

    // 1. Signature
    const key = await keys.getKey(jwksUrl, typeof header.kid === "string" ? header.kid : null, alg);
    const signed = Buffer.from(`${headerPart}.${payloadPart}`, "ascii");
    const signature = Buffer.from(signaturePart, "base64url");
    const valid = verifySignature(hash, signed, alg.startsWith("ES") ? { key, dsaEncoding: "ieee-p1363" } : key, signature);
    if (!valid) {
        throw invalid("the signature does not match the keys of the provider");
    }

    const claims = decodePart(payloadPart, "payload");
    const now = expected.nowSeconds ?? Math.floor(Date.now() / 1000);
    const skew = expected.clockSkewSeconds ?? 60;

    // 2. Issuer
    if (!expected.issuers.includes(String(claims.iss ?? ""))) {
        throw invalid("it was issued by another provider (iss)");
    }
    // 3. Audience
    const audiences: string[] = Array.isArray(claims.aud) ? claims.aud.map(String) : [String(claims.aud ?? "")];
    if (!audiences.includes(expected.audience)) {
        throw invalid("it was made for another application (aud)");
    }
    if (audiences.length > 1 && String(claims.azp ?? "") !== expected.audience) {
        throw invalid("it has several audiences and azp is not this application");
    }
    // 4. Times
    if (typeof claims.exp !== "number" || claims.exp + skew <= now) {
        throw invalid("it expired (exp)");
    }
    if (typeof claims.iat === "number" && claims.iat - skew > now) {
        throw invalid("it was issued in the future (iat)");
    }
    // 5. Nonce
    if (typeof claims.nonce !== "string" || !sameText(claims.nonce, expected.nonce)) {
        throw invalid("its nonce is not the one of this login");
    }
    // 6. Subject
    if (typeof claims.sub !== "string" || claims.sub.trim() === "") {
        throw invalid("it has no subject (sub)");
    }
    return claims;
}
