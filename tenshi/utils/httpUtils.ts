import { randomBytes } from 'crypto';
import { ConstGeneral } from 'tenshi/consts/Const';
import { Request } from 'express';

/**
 * Retrieves the IP address of the request.
 * It checks for the IP address in different headers and falls back to the default value if not found.
 *
 * req.ip already honours the Express "trust proxy" setting (SERVER.TRUST_PROXY): behind a proxy,
 * set it so req.ip is the real client and not the proxy.
 *
 * @param {Request} req - The request object.
 * @return {string} The IP address of the request.
 */
export function getIpAddress(req: Request): string {
    // Get the forwarded IP address from the header
    const forwardedFor = req.headers[ConstGeneral.HEADER_X_FORWARDED_FOR];
    let ipForwardedFor: string | null;

    // Check if the forwarded IP address is an array or not
    if (Array.isArray(forwardedFor)) {
        // If it is an array, use the first IP address
        ipForwardedFor = forwardedFor[0];
    } else {
        // If it is not an array, use it as is or assign null if it is undefined
        ipForwardedFor = forwardedFor || null;
    }

    // Get the IP address of the request
    const ipAddress = req.ip || // Use the IP address from the request object
                      ipForwardedFor || // Use the forwarded IP address if available
                      req.socket?.remoteAddress || // Use the IP address from the socket object
                      "unknown_ip"; // Use a default value if all above are not available

    return plainIp(ipAddress);
}

/**
 * An IPv4 address the way a person knows it: a server that listens on IPv6 gives it as "::ffff:203.0.113.7". Anything
 * else is returned as it came.
 */
export function plainIp(ip: string): string {
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
    return mapped ? mapped[1] : ip;
}


/**
 * True when the address can't identify a real client: unknown, loopback (a reverse proxy on the
 * same machine) or a private network (a load balancer). Used by SERVER.RATE_LIMIT.SKIP_PRIVATE_IPS.
 *
 * @param {string | null | undefined} ip - The address returned by getIpAddress.
 * @return {boolean} True if it is not a public client address.
 */
export function isPrivateOrUnknownIp(ip: string | null | undefined): boolean {
    if (!ip || ip === "unknown_ip") {
        return true;
    }

    const address = ip.toLowerCase().startsWith("::ffff:") ? ip.slice(7) : ip.toLowerCase();

    if (address.includes(":")) {
        // IPv6: loopback, unique local (fc00::/7) and link-local (fe80::/10)
        return address === "::1" || /^f[cd]/.test(address) || /^fe[89ab]/.test(address);
    }

    const [a, b] = address.split(".").map(Number);
    return a === 127                              // loopback
        || a === 10                               // 10.0.0.0/8
        || (a === 172 && b >= 16 && b <= 31)      // 172.16.0.0/12
        || (a === 192 && b === 168)               // 192.168.0.0/16
        || (a === 169 && b === 254);              // link-local
}


/** Letters of an error reference: no 0/O or 1/I, so a person can read it aloud without mistakes. */
const ERROR_REFERENCE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ERROR_REFERENCE_LENGTH = 8;

/**
 * A short code that joins what the client sees with the full error in the server log.
 * The client gets «Error reference: 7F3KQ9WX» instead of the technical text (SQL, table
 * names, stack); the log line starts with «[ref 7F3KQ9WX]».
 *
 * @return {string} 8 characters from ERROR_REFERENCE_ALPHABET.
 */
export function newErrorReference(): string {
    let reference = "";
    for (const byte of randomBytes(ERROR_REFERENCE_LENGTH)) {
        reference += ERROR_REFERENCE_ALPHABET[byte % ERROR_REFERENCE_ALPHABET.length];
    }
    return reference;
}

/** What the client gets in `data` of a server error. */
export function errorReferenceText(reference: string): string {
    return `Error reference: ${reference}`;
}


/** A JSON Web Token anywhere in a text (three base64url parts). */
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g;

/** Names whose values are secrets (in "name=value" and in JSON). */
const SECRET_NAMES = "(?:[A-Za-z0-9]+_)*(?:password|passwd|secret|api_key|apikey|token|authorization)";

/**
 * Masks the secrets that travel in URLs before a URL is logged: the token segments of the
 * public token routes and any `token=` / `password=` / `api_key=` query value.
 *
 * @param {string} url - The request URL or path.
 * @return {string} The URL with "***" in place of the secrets.
 */
export function maskUrlSecrets(url: string): string {
    if (!url) {
        return url;
    }

    return url
        .replace(/(\/(?:refresh_token|confirmation_register|active_user|verify_forgot_password|reset_password)\/)[^/?#\s]+/gi, "$1***")
        .replace(new RegExp(`([?&]${SECRET_NAMES}=)[^&#\\s]*`, "gi"), "$1***")
        .replace(JWT_PATTERN, "***");
}


/**
 * A text that can be written to a log or answered to a client without secrets:
 *  - JSON Web Tokens and bcrypt hashes;
 *  - `password=...`, `api_key=...`, `token=...` (and names ending in them);
 *  - JSON values of secret names ("password": "...", "refresh_token": "...");
 *  - the path and query of web addresses (they can carry keys), keeping where they went.
 * Anything that is not text comes back as it is.
 *
 * @param {unknown} value - The text (message or data).
 * @return {unknown} The same text without secrets.
 */
export function maskSecretsForLog<T>(value: T): T {
    if (typeof value !== "string" || value === "") {
        return value;
    }

    const masked = value
        .replace(JWT_PATTERN, "***")
        // credentials inside any address: mysql://user:password@host, redis://:password@host
        .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s@/]+@/gi, "$1***@")
        // bcrypt hashes ($2a$, $2b$, $2y$)
        .replace(/\$2[abxy]?\$\d{2}\$[./A-Za-z0-9]{53}/g, "***")
        .replace(/https?:\/\/[^\s"'<>]+/gi, (url) => {
            try {
                const address = new URL(url);
                const bare = (address.pathname === "/" || address.pathname === "") && !address.search && !address.username && !address.password;
                return bare ? url : `${address.origin}/…`;
            } catch {
                return "[hidden address]";
            }
        })
        .replace(new RegExp(`(^|[^A-Za-z0-9])(${SECRET_NAMES})=[^&\\s"']*`, "gi"), "$1$2=***")
        .replace(new RegExp(`("${SECRET_NAMES}"\\s*:\\s*")(?:\\\\.|[^"\\\\])*`, "gi"), "$1***")
        .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1***");

    return masked as unknown as T;
}
