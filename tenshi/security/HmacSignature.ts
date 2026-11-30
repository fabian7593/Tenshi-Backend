import { createHmac, timingSafeEqual } from "crypto";

/*
    Signatures with a timestamp, in the format Stripe made common:

        <Header>: t=1767225600,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd

        v1 = hex( HMAC-SHA256( secret, "<t>.<raw body>" ) )

    The timestamp is inside what is signed, so an old request copied by someone cannot be sent again
    later (the receiver refuses timestamps older than its tolerance, usually 5 minutes). A header may
    carry several v1 values (while a secret is being rotated): any of them may match.

    Used by the outgoing webhooks of Tenshi (Tenshi-Signature), the webhooks of the fake payment
    provider (Fake-Signature) and the verification of Stripe-Signature.
*/

/** hex( HMAC-SHA256(secret, "<timestamp>.<payload>") ) */
export function signTimestamped(secret: string, timestamp: number, payload: string | Buffer): string {
    return createHmac("sha256", secret)
        .update(`${timestamp}.`, "utf8")
        .update(typeof payload === "string" ? Buffer.from(payload, "utf8") : payload)
        .digest("hex");
}

/** The header value "t=<timestamp>,v1=<signature>". */
export function signatureHeader(secret: string, payload: string | Buffer, timestamp: number = Math.floor(Date.now() / 1000)): string {
    return `t=${timestamp},v1=${signTimestamped(secret, timestamp, payload)}`;
}

/** The parts of a header: its timestamp (null when missing) and every v1 signature. */
export function parseSignatureHeader(header: string | null | undefined): { timestamp: number | null; signatures: string[] } {
    let timestamp: number | null = null;
    const signatures: string[] = [];
    for (const part of String(header ?? "").split(",")) {
        const index = part.indexOf("=");
        if (index <= 0) continue;
        const key = part.slice(0, index).trim();
        const value = part.slice(index + 1).trim();
        if (key === "t" && /^\d+$/.test(value)) timestamp = Number(value);
        if (key === "v1" && /^[0-9a-f]{64}$/i.test(value)) signatures.push(value.toLowerCase());
    }
    return { timestamp, signatures };
}

/** Compares two hex texts in constant time (a plain === leaks how many characters matched). */
export function hexEquals(a: string, b: string): boolean {
    const left = Buffer.from(a, "hex");
    const right = Buffer.from(b, "hex");
    return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

export interface VerifyTimestampedOptions {
    /** The raw body exactly as it arrived (never a JSON.stringify of the parsed body) */
    payload: string | Buffer;
    /** The value of the signature header */
    header: string | null | undefined;
    secret: string;
    /** Largest age of the timestamp, in seconds (default 300). 0 = do not check the age */
    toleranceSeconds?: number;
    /** Now, in seconds (tests) */
    nowSeconds?: number;
}

/** Why a signature was refused, or null when it is valid. */
export function timestampedSignatureProblem(options: VerifyTimestampedOptions): string | null {
    if (typeof options.secret !== "string" || options.secret === "") return "no secret is configured to check the signature";
    const { timestamp, signatures } = parseSignatureHeader(options.header);
    if (timestamp === null || signatures.length === 0) return "the signature header is missing or malformed";
    const tolerance = options.toleranceSeconds ?? 300;
    const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (tolerance > 0 && Math.abs(now - timestamp) > tolerance) return "the signature timestamp is outside the tolerance";
    const expected = signTimestamped(options.secret, timestamp, options.payload);
    return signatures.some(signature => hexEquals(signature, expected)) ? null : "the signature does not match";
}

/** true when the header signs the payload with the secret and the timestamp is recent. */
export function verifyTimestampedSignature(options: VerifyTimestampedOptions): boolean {
    return timestampedSignatureProblem(options) === null;
}
