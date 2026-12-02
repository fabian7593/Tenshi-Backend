import { createHmac } from "crypto";
import ConfigManager from "tenshi/config/ConfigManager";
import { safeEqual } from "tenshi/utils/encryptionUtils";

/*
    The one-click unsubscribe of the emails of news (RFC 8058 and RFC 2369).

    The link carries the id of the user and a signature (HMAC-SHA256 with a key derived from JWT.FORGOT_PASS_TOKEN.SECRET_KEY:
    no new secret to configure; changing that secret invalidates the old links). It has no expiry on purpose: an email
    from last year must still unsubscribe. A link only does one thing: unsubscribe (POST /email/unsubscribe/:token) or
    subscribe again (POST /email/resubscribe/:token) the user it was made for.

    Every email of category "news" gets the headers
        List-Unsubscribe: <https://backend/email/unsubscribe/TOKEN>
        List-Unsubscribe-Post: List-Unsubscribe=One-Click
    which Gmail and Yahoo ask of bulk senders and which show the "Unsubscribe" button of the mail client.
*/

const LABEL = "tenshi-unsubscribe-v1";

function key(): Buffer {
    const secret = String(ConfigManager.getInstance().getConfig().JWT.FORGOT_PASS_TOKEN.SECRET_KEY ?? "");
    return createHmac("sha256", secret).update(LABEL).digest();
}

function sign(userId: string): string {
    return createHmac("sha256", key()).update(`unsubscribe:${userId}`).digest("base64url");
}

/** The signed token of [userId]: `<id in base64url>.<signature>`. */
export function unsubscribeToken(userId: string): string {
    return `${Buffer.from(String(userId), "utf8").toString("base64url")}.${sign(String(userId))}`;
}

/** The id of the user [token] was made for, or null when it is not a token of this server. */
export function userOfUnsubscribeToken(token: unknown): string | null {
    if (typeof token !== "string" || token.length > 300) return null;
    const parts = token.split(".");
    if (parts.length !== 2 || parts[0] === "" || parts[1] === "") return null;
    const userId = Buffer.from(parts[0], "base64url").toString("utf8");
    if (userId === "" || Buffer.from(userId, "utf8").toString("base64url") !== parts[0]) return null;
    return safeEqual(sign(userId), parts[1]) ? userId : null;
}

/** The address of the unsubscribe of [userId] (the base is COMPANY.BACKEND_HOST). */
export function unsubscribeUrl(userId: string): string {
    const base = String(ConfigManager.getInstance().getConfig().COMPANY.BACKEND_HOST ?? "");
    return `${base}${base.endsWith("/") || base === "" ? "" : "/"}email/unsubscribe/${unsubscribeToken(userId)}`;
}

/** The headers of an email of news for [userId]. */
export function unsubscribeHeaders(userId: string): Record<string, string> {
    return {
        "List-Unsubscribe": `<${unsubscribeUrl(userId)}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    };
}