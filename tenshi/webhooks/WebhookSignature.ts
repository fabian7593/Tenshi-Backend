import { signatureHeader, verifyTimestampedSignature } from "tenshi/security/HmacSignature";

/*
    How the receiver of a Tenshi webhook knows it comes from us and was not changed or replayed.

    Every delivery carries the header

        Tenshi-Signature: t=1767225600,v1=<hex HMAC-SHA256 of "1767225600.<raw body>" with the endpoint secret>

    The secret ("whsec_...") is shown once, when the endpoint is created or its secret is rotated.

    In the receiver (any Node app; the same check works in any language):

        import express from "express";
        import { verifyWebhookSignature } from "<tenshi>/tenshi/webhooks/WebhookSignature";

        app.post("/hooks/tenshi", express.raw({ type: "application/json" }), (req, res) => {
            // The RAW body: a JSON.stringify of the parsed body would not have the same bytes
            if (!verifyWebhookSignature(req.body, req.header("Tenshi-Signature"), process.env.TENSHI_WEBHOOK_SECRET!)) {
                return res.status(400).send("bad signature");
            }
            const event = JSON.parse(req.body.toString("utf8"));   // { id, type, created_at, data }
            // Answer 2xx quickly; a delivery can arrive more than once: use event.id to skip repeats
            res.sendStatus(204);
        });

    A timestamp older than 5 minutes is refused (an old request copied by someone cannot be replayed).
*/

/** The header with the signature. */
export const WEBHOOK_SIGNATURE_HEADER = "Tenshi-Signature";

/** The value of Tenshi-Signature for [body] (what the sender puts in the header). */
export function signWebhook(secret: string, body: string | Buffer, timestamp: number = Math.floor(Date.now() / 1000)): string {
    return signatureHeader(secret, body, timestamp);
}

/**
 * true when [header] (Tenshi-Signature) signs [rawBody] with [secret] and its timestamp is at most
 * [toleranceSeconds] old (default 300; 0 = do not check the age).
 */
export function verifyWebhookSignature(rawBody: string | Buffer, header: string | null | undefined, secret: string,
                                       toleranceSeconds: number = 300, nowSeconds?: number): boolean {
    return verifyTimestampedSignature({ payload: rawBody, header, secret, toleranceSeconds, nowSeconds });
}
