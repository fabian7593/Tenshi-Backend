import crypto from "crypto";
import ConfigManager from "tenshi/config/ConfigManager";

/*
    Signed download addresses of the local storage (the S3 storage has its own presigned URLs, see
    IFileStorage.getTemporaryUrl):

        const link = createSignedDownload(documentId);     // { token, expiresAt }
        GET /files/signed/<token>                          streams the file until it expires

    The token is "<payload>.<signature>": the payload says which document and until when (seconds
    since 1970), the signature is an HMAC-SHA256 of the payload. Changing the document or the expiry
    breaks the signature. Whoever has the address can download until it expires, so it is only given
    to a user who may read the document (the route that makes it checks the permission).
    The key is UPLOADS.SIGNING_SECRET, or one derived from the JWT secret, never the JWT secret itself.
*/

/** What a token says. */
export interface SignedDownload {
    documentId: number;
    /** Seconds since 1970 */
    expiresAt: number;
}

/** Why a token is not accepted. */
export type SignedDownloadProblem = "malformed" | "tampered" | "expired";

function signingKey(): string {
    const config = ConfigManager.getInstance().getConfig();
    const own = config.UPLOADS.SIGNING_SECRET;
    if (own !== "") return own;
    return crypto.createHmac("sha256", config.JWT.MAIN_TOKEN.SECRET_KEY).update("tenshi:signed-downloads:v1").digest("hex");
}

function sign(payload: string): string {
    return crypto.createHmac("sha256", signingKey()).update(payload).digest("base64url");
}

/** A token that opens document [documentId] for [minutes] (UPLOADS.SIGNED_URL_MINUTES by default). */
export function createSignedDownload(documentId: number, minutes?: number, now: Date = new Date()): { token: string; expiresAt: Date } {
    const lifetime = minutes ?? ConfigManager.getInstance().getConfig().UPLOADS.SIGNED_URL_MINUTES;
    const expiresAt = Math.floor(now.getTime() / 1000) + Math.max(1, Math.round(lifetime * 60));
    const payload = Buffer.from(`${documentId}.${expiresAt}`).toString("base64url");
    return { token: `${payload}.${sign(payload)}`, expiresAt: new Date(expiresAt * 1000) };
}

/** Checks a token: what it says, or why it is refused. */
export function verifySignedDownload(token: string, now: Date = new Date()): { ok: true; download: SignedDownload } | { ok: false; problem: SignedDownloadProblem } {
    const parts = String(token ?? "").split(".");
    if (parts.length !== 2 || parts[0] === "" || parts[1] === "") return { ok: false, problem: "malformed" };

    const expected = Buffer.from(sign(parts[0]));
    const received = Buffer.from(parts[1]);
    if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
        return { ok: false, problem: "tampered" };
    }

    const fields = Buffer.from(parts[0], "base64url").toString("utf8").split(".");
    const documentId = Number(fields[0]);
    const expiresAt = Number(fields[1]);
    if (fields.length !== 2 || !Number.isInteger(documentId) || documentId < 1 || !Number.isInteger(expiresAt)) {
        return { ok: false, problem: "malformed" };
    }
    if (expiresAt * 1000 <= now.getTime()) return { ok: false, problem: "expired" };
    return { ok: true, download: { documentId, expiresAt } };
}
