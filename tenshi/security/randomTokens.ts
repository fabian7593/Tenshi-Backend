import { createHash, randomBytes } from "crypto";

/*
    Random values for the login flows (OAuth state, PKCE, nonce, exchange codes, 2FA challenges) and
    the hash under which they are stored. Only crypto.randomBytes: never Math.random for security.
*/

/** [bytes] random bytes as base64url text (32 bytes = 43 characters, 256 bits). */
export function randomToken(bytes: number = 32): string {
    return randomBytes(bytes).toString("base64url");
}

/** SHA-256 of a text, in hex (64 characters): how single-use values are stored. */
export function sha256Hex(text: string): string {
    return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

/** SHA-256 of a text, as base64url (the PKCE S256 code challenge uses this form). */
export function sha256Base64Url(text: string): string {
    return createHash("sha256").update(String(text ?? ""), "ascii").digest("base64url");
}
