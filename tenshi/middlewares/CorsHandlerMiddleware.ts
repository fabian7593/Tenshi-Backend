import { Request, Response, NextFunction } from 'express';
import ConfigManager from 'tenshi/config/ConfigManager';

/**
 * CORS: which websites may call this API from a browser.
 *
 * Requests without an `Origin` header (mobile apps, servers, curl) are not affected.
 * Config (tenshi-config.json -> SERVER.CORS):
 *   ALLOWED_ORIGINS   - exact origins: scheme + host + port, no path ("http://localhost:4200")
 *   ALLOW_CREDENTIALS - send Access-Control-Allow-Credentials (default true)
 *   MODE              - "enforce" (default): only the listed origins get CORS headers, any other
 *                       site gets none and the browser blocks the answer.
 *                       "observe": answers every origin as older versions did and logs the unknown
 *                       ones once (a temporary aid to build the list; never leave it in production).
 *
 * Before, every origin was copied back with credentials allowed, and a second open cors() ran too.
 */

export type CorsMode = "observe" | "enforce";

export interface CorsSettings {
    mode: CorsMode;
    allowedOrigins: string[];
    allowCredentials: boolean;
}

/** An attacker can send any Origin: after this many different ones, new ones are no longer logged. */
const MAX_LOGGED_ORIGINS = 200;
export const ALLOWED_HEADERS = 'Origin, X-Requested-With, Content-Type, Accept, Accept-Language, Authorization, X-Api-Key, Device-Info, Range, '+
    // The tus protocol of the resumable uploads (module uploads)
    'Tus-Resumable, Upload-Length, Upload-Offset, Upload-Metadata, Upload-Defer-Length, Upload-Checksum, Upload-Concat, X-HTTP-Method-Override';
/** What a browser may read from an answer: the ranges of a download and what the tus clients need. */
export const EXPOSED_HEADERS = 'Content-Range, Content-Length, Accept-Ranges, Content-Disposition, Location, Upload-Offset, Upload-Length, Upload-Metadata, Tus-Resumable';
export const ALLOWED_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';

const loggedOrigins = new Set<string>();

/** The CORS settings of the configuration, with safe defaults when the block is missing or wrong. */
export function readCorsSettings(): CorsSettings {
    try {
        const cors: any = ConfigManager.getInstance().getConfig()?.SERVER?.CORS;
        const mode: CorsMode = cors?.MODE === "observe" ? "observe" : "enforce";
        const allowedOrigins = Array.isArray(cors?.ALLOWED_ORIGINS)
            ? cors.ALLOWED_ORIGINS
                .filter((origin: unknown): origin is string => typeof origin === "string" && origin.trim() !== "")
                .map((origin: string) => origin.trim().replace(/\/+$/, ""))
            : [];
        return { mode, allowedOrigins, allowCredentials: cors?.ALLOW_CREDENTIALS !== false };
    } catch {
        return { mode: "enforce", allowedOrigins: [], allowCredentials: true };
    }
}

function logUnknownOrigin(origin: string, request: Request, log: (message: string) => void): void {
    if (loggedOrigins.has(origin) || loggedOrigins.size >= MAX_LOGGED_ORIGINS) return;
    loggedOrigins.add(origin);
    // Only the origin and the route's path: never the query (it can carry a token)
    log(`[CORS] origin not in SERVER.CORS.ALLOWED_ORIGINS: ${JSON.stringify(origin)} ${request.method} ${request.path}`);
}

/**
 * Builds the middleware. The settings and the log are parameters so the tests can try both modes.
 */
export function createCorsHandler(
    getSettings: () => CorsSettings = readCorsSettings,
    log: (message: string) => void = (message) => console.warn(`[${new Date().toISOString()}] ${message}`)
) {
    return function CorsHandlerMiddleware(req: Request, res: Response, next: NextFunction) {
        const origin = req.header('origin');

        // Apps and servers: no Origin, nothing to decide
        if (!origin) {
            if (req.method === 'OPTIONS') return res.status(204).end();
            return next();
        }

        const settings = getSettings();
        const isAllowed = settings.allowedOrigins.includes(origin) || settings.allowedOrigins.includes("*");
        if (!isAllowed) logUnknownOrigin(origin, req, log);

        res.header('Vary', 'Origin');
        if (isAllowed || settings.mode === 'observe') {
            res.header('Access-Control-Allow-Origin', origin);
            res.header('Access-Control-Expose-Headers', EXPOSED_HEADERS);
            res.header('Access-Control-Allow-Headers', ALLOWED_HEADERS);
            // Credentials are never sent with the "*" wildcard
            if (settings.allowCredentials && !settings.allowedOrigins.includes("*")) {
                res.header('Access-Control-Allow-Credentials', 'true');
            }
            if (req.method === 'OPTIONS') {
                res.header('Access-Control-Allow-Methods', ALLOWED_METHODS);
                res.header('Access-Control-Max-Age', '600');
            }
        }

        if (req.method === 'OPTIONS') {
            return res.status(204).end();
        }
        next();
    };
}

/** Forgets the origins already logged (tests only). */
export function resetLoggedOriginsForTests(): void {
    loggedOrigins.clear();
}

export const CorsHandlerMiddleware = createCorsHandler();
