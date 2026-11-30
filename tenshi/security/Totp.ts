import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { base32Encode } from "tenshi/security/Base32";

/*
    One-time codes of authenticator apps (Google Authenticator, Microsoft Authenticator, Authy...).

     - HOTP (RFC 4226): a code from a secret and a counter.
     - TOTP (RFC 6238): HOTP where the counter is the time step, floor(unix seconds / 30). The app and
       the server compute the same code at the same time, without talking to each other.

    Tested with the test vectors of the RFCs (test/unit/Totp.test.ts). Defaults: SHA-1, 6 digits, 30 s,
    which is what every authenticator app supports.
*/

export type TotpAlgorithm = "sha1" | "sha256" | "sha512";

export interface TotpOptions {
    /** Digits of the code (6 by default; the RFC test vectors use 8) */
    digits?: number;
    /** Seconds of a time step (30 by default) */
    period?: number;
    algorithm?: TotpAlgorithm;
}

const DEFAULTS: Required<TotpOptions> = { digits: 6, period: 30, algorithm: "sha1" };

/** A new random TOTP secret: 20 bytes (160 bits, the size RFC 4226 recommends for SHA-1). */
export function generateTotpSecret(bytes: number = 20): Buffer {
    return randomBytes(bytes);
}

/** The HOTP code of [secret] for [counter] (RFC 4226, section 5.3). */
export function hotp(secret: Buffer, counter: number, options: TotpOptions = {}): string {
    const { digits, algorithm } = { ...DEFAULTS, ...options };
    if (!Number.isSafeInteger(counter) || counter < 0) {
        throw new Error("The HOTP counter must be a positive integer");
    }
    // The counter as 8 bytes, big endian
    const message = Buffer.alloc(8);
    message.writeBigUInt64BE(BigInt(counter));
    const hmac = createHmac(algorithm, secret).update(message).digest();

    // Dynamic truncation: 4 bytes from the offset given by the last 4 bits
    const offset = hmac[hmac.length - 1] & 0x0f;
    const binary = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
    return String(binary % 10 ** digits).padStart(digits, "0");
}

/** The time step of [unixSeconds]. */
export function timeStep(unixSeconds: number, period: number = DEFAULTS.period): number {
    return Math.floor(unixSeconds / period);
}

/** The TOTP code of [secret] at [unixSeconds] (RFC 6238). */
export function totp(secret: Buffer, unixSeconds: number = Date.now() / 1000, options: TotpOptions = {}): string {
    const { period } = { ...DEFAULTS, ...options };
    return hotp(secret, timeStep(unixSeconds, period), options);
}

export interface VerifyTotpOptions extends TotpOptions {
    /** Now, in Unix seconds (tests pass a fixed time) */
    unixSeconds?: number;
    /**
     * Steps accepted before and after now (1 = the previous, the current and the next code: about
     * ±30 s for clocks that are a little off). Default 1.
     */
    window?: number;
    /** The last step already accepted for this user: that one and older ones are refused (no reuse) */
    lastUsedStep?: number | null;
}

/** Compares two codes in constant time. */
function sameCode(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Checks a code typed by the user. Returns the time step it matched (store it as the last used
 * step, so the same code never works twice), or null when it is not valid now.
 */
export function verifyTotp(secret: Buffer, code: string, options: VerifyTotpOptions = {}): number | null {
    const { digits, period } = { ...DEFAULTS, ...options };
    const typed = String(code ?? "").replace(/\s+/g, "");
    if (!new RegExp(`^\\d{${digits}}$`).test(typed)) {
        return null;
    }
    const now = timeStep(options.unixSeconds ?? Date.now() / 1000, period);
    const window = Math.max(0, Math.floor(options.window ?? 1));
    const lastUsed = options.lastUsedStep ?? null;

    let matched: number | null = null;
    // Every step of the window is computed (no early exit): the time does not tell which one matched
    for (let step = now - window; step <= now + window; step++) {
        if (step < 0) continue;
        if (sameCode(hotp(secret, step, options), typed) && matched === null) {
            matched = step;
        }
    }
    if (matched === null) return null;
    if (lastUsed !== null && matched <= lastUsed) return null;
    return matched;
}

export interface OtpAuthUriOptions {
    /** Who issues it: the name the app shows (COMPANY.NAME or TWO_FACTOR.ISSUER) */
    issuer: string;
    /** The account inside the app (the email of the user) */
    account: string;
    secret: Buffer;
    digits?: number;
    period?: number;
    algorithm?: TotpAlgorithm;
}

/**
 * The otpauth:// URI an authenticator app understands (the "Key Uri Format"). The front end draws it
 * as a QR code; the user can also type the secret by hand.
 */
export function otpauthUri(options: OtpAuthUriOptions): string {
    const issuer = String(options.issuer ?? "").trim() || "Tenshi";
    const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(String(options.account ?? ""))}`;
    const params = new URLSearchParams({
        secret: base32Encode(options.secret),
        issuer,
        algorithm: (options.algorithm ?? DEFAULTS.algorithm).toUpperCase(),
        digits: String(options.digits ?? DEFAULTS.digits),
        period: String(options.period ?? DEFAULTS.period),
    });
    return `otpauth://totp/${label}?${params.toString()}`;
}
