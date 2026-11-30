import { Request } from "express";
import ConfigManager from "tenshi/config/ConfigManager";
import { sameSecret } from "tenshi/utils/apiKeyUtils";
import { getIpAddress, isPrivateOrUnknownIp } from "tenshi/utils/httpUtils";

/*
    The real IP of a visitor when a trusted server calls the API on their behalf (a server-side
    rendered front end, a BFF): every request comes from that server's address, so without this all
    the visitors would share one rate limit and the logs would show only the server.

    SERVER.TRUSTED_CLIENT_IP:
      ENABLED          false (default) = the header is ignored
      HEADER           header with the visitor IP (default x-client-ip)
      PROXY_KEY_HEADER header with the key of the trusted server (default x-proxy-key)
      PROXY_KEY        that key (a secret; TENSHI_TRUSTED_PROXY_KEY)

    The header is believed only when the request carries the key (compared in constant time) and the
    value is one public address: a private or loopback address is never believed (the limits skip
    those), so a leaked key cannot switch a limit off.

    This is not the reverse proxy case: behind Nginx or a load balancer use SERVER.TRUST_PROXY.
*/

/** An IPv4 or IPv6 address: digits, hex letters, dots and colons only. */
const IP_PATTERN = /^[0-9A-Fa-f:.]{3,45}$/;

function header(req: Request, name: string): string {
    const value = req.headers[String(name).toLowerCase()];
    return String(Array.isArray(value) ? value[0] : value ?? "").trim();
}

/** The visitor IP sent by the trusted server, or null when it is not trusted (or not valid). */
export function trustedClientIp(req: Request): string | null {
    const settings = ConfigManager.getInstance().getConfig().SERVER.TRUSTED_CLIENT_IP;
    if (!settings || settings.ENABLED !== true || !settings.PROXY_KEY) return null;
    if (!sameSecret(header(req, settings.PROXY_KEY_HEADER || "x-proxy-key"), settings.PROXY_KEY)) return null;

    const ip = header(req, settings.HEADER || "x-client-ip").split(",")[0].trim();
    return IP_PATTERN.test(ip) && !isPrivateOrUnknownIp(ip) ? ip : null;
}

/** The IP that stands for the person behind a request: the trusted one, or the request's own address. */
export function clientIpAddress(req: Request): string {
    return trustedClientIp(req) ?? getIpAddress(req);
}
