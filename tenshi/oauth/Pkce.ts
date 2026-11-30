import { randomToken, sha256Base64Url } from "tenshi/security/randomTokens";

/*
    PKCE (RFC 7636): proof that the code of the callback is exchanged by the same app that started
    the login. A random "verifier" stays on the server (in the state ticket); only its SHA-256, the
    "challenge", goes to the provider. Whoever steals the code cannot exchange it without the verifier.
*/

export interface PkcePair {
    /** 43 random characters (256 bits): kept on the server */
    verifier: string;
    /** BASE64URL(SHA-256(verifier)): sent in the authorization request */
    challenge: string;
    method: "S256";
}

export function createPkcePair(): PkcePair {
    const verifier = randomToken(32);
    return { verifier, challenge: sha256Base64Url(verifier), method: "S256" };
}
