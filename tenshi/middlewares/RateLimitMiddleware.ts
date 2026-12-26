import { ConstMessagesJson, ConstStatusJson } from 'tenshi/consts/Const';
import { Request, Response, NextFunction } from 'express';
import { RateLimiterAbstract, RateLimiterMemory, RateLimiterMySQL, RateLimiterRes } from 'rate-limiter-flexible';
import ConfigManager  from "tenshi/config/ConfigManager";
import HttpAction from 'tenshi/helpers/HttpAction';
import { isPrivateOrUnknownIp } from 'tenshi/utils/httpUtils';
import { clientIpAddress } from 'tenshi/utils/trustedClientIp';
import { Database } from 'tenshi/persistance/TypeORMConnection';
import { DataSource } from 'typeorm';
import { inProcessIdentityOf } from 'tenshi/helpers/InProcessRequest';
import { rateLimitedData } from 'tenshi/errors/RefusalReasons';
import { translatedEngine } from 'tenshi/persistance/Dialect/EngineConnection';
import { rateLimitPool } from 'tenshi/persistance/Dialect/RateLimitPool';

/** The 429 of a rate limit: data { reason: "rate_limited" } (the text is for humans, the screen reads the reason). */
function tooManyRequests(res: Response) {
    const httpExec = new HttpAction(res);
    return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.TOO_MANY_REQUESTS, httpExec.messageOf(ConstMessagesJson.TOO_MANY_REQUESTS), rateLimitedData());
}

/**
 * RateLimitMiddleware limits the number of requests per client IP within a time window,
 * as a basic protection against request floods (DoS) and password guessing.
 *
 * Config (tenshi-config.json -> SERVER.RATE_LIMIT), independent of SERVER.IS_DEBUGGING:
 *   ENABLED          - false = no limit
 *   STORE            - "memory" (default: this process) or "database" (table tenshi_rate_limits of the
 *                      same database, shared by every process of a cluster)
 *   MAX_REQUESTS     - requests allowed per IP within the window
 *   WINDOW_SECONDS   - window length
 *   SKIP_PRIVATE_IPS - do not count loopback/private/unknown addresses (default false)
 *
 * The limiter is created once and shared by every request. With the database store, a memory
 * limiter takes over while the database does not answer (never cut traffic because of the limiter).
 * Behind a reverse proxy set SERVER.TRUST_PROXY, so the client IP (req.ip) is the visitor's.
 *
 * @param {Request} req - The express request object.
 * @param {Response} res - The express response object.
 * @param {NextFunction} next - The next middleware function.
 */
export const RATE_LIMIT_TABLE = "tenshi_rate_limits";

let limiter: RateLimiterAbstract | null = null;
let limiterSettings = "";

/**
 * The DataSource the database store can use, or null. Until the DataSource is connected the counters stay in memory.
 */
function databaseForLimiter(store: "memory" | "database"): DataSource | null {
    if (store !== "database") {
        return null;
    }
    return Database.current();
}

/**
 * Counters in the table tenshi_rate_limits, shared by every process of a cluster. A memory limiter
 * takes over while the database does not answer (the "insurance" of rate-limiter-flexible).
 */
function createDatabaseLimiter(dataSource: DataSource, maxRequests: number, windowSeconds: number, keyPrefix: string = "tenshi"): RateLimiterMySQL {
    return new RateLimiterMySQL({
        // The mysql2 pool of the single DataSource (DB.CONNECTION_LIMIT): no second pool. The other engines get one that looks like it
        storeClient: translatedEngine(dataSource.options.type) === null ? (dataSource.driver as any).pool : rateLimitPool(dataSource, RATE_LIMIT_TABLE),
        storeType: "pool",
        dbName: String(dataSource.options.database),
        tableName: RATE_LIMIT_TABLE,
        // The table comes from the migrations: the library must not create it
        tableCreated: true,
        keyPrefix,
        points: maxRequests,
        duration: windowSeconds,
        insuranceLimiter: new RateLimiterMemory({ points: maxRequests, duration: windowSeconds }),
    });
}

/** The limiter of these settings (a new one only when the settings change). */
export function getRateLimiter(maxRequests: number, windowSeconds: number, store: "memory" | "database"): RateLimiterAbstract {
    const dataSource = databaseForLimiter(store);
    const settings = `${maxRequests}/${windowSeconds}/${dataSource !== null ? "database" : "memory"}`;
    if (limiter !== null && limiterSettings === settings) {
        return limiter;
    }

    if (dataSource !== null) {
        limiter = createDatabaseLimiter(dataSource, maxRequests, windowSeconds);
    } else {
        limiter = new RateLimiterMemory({ points: maxRequests, duration: windowSeconds });
    }
    limiterSettings = settings;
    return limiter;
}

export default async function RateLimitMiddleware(req : Request, res: Response, next: NextFunction) {

    const rateLimit = ConfigManager.getInstance().getConfig().SERVER.RATE_LIMIT;
    // A request the application makes to itself (a tool of its MCP server) was already counted
    // as the outer request (the limits of its routes still apply)
    if (!rateLimit || rateLimit.ENABLED !== true || inProcessIdentityOf(req) !== null) {
        return next();
    }

    const ipAddress = clientIpAddress(req);
    if (rateLimit.SKIP_PRIVATE_IPS === true && isPrivateOrUnknownIp(ipAddress)) {
        return next();
    }

    const maxRequests = Number(rateLimit.MAX_REQUESTS) > 0 ? Number(rateLimit.MAX_REQUESTS) : 10;
    const windowSeconds = Number(rateLimit.WINDOW_SECONDS) > 0 ? Number(rateLimit.WINDOW_SECONDS) : 1;

    try {
        await getRateLimiter(maxRequests, windowSeconds, rateLimit.STORE === "database" ? "database" : "memory").consume(ipAddress);
    } catch (rejection) {
        if (rejection instanceof RateLimiterRes) {
            res.set('Retry-After', String(Math.max(1, Math.ceil(rejection.msBeforeNext / 1000))));
            return tooManyRequests(res);
        }
        // Any other error comes from the limiter itself: never cut traffic because of it
    }

    next();
}

/** Tests only: forget the shared limiter (and the limiters of routeRateLimit). */
export function resetRateLimitForTests(): void {
    limiter = null;
    limiterSettings = "";
    namedLimiters.clear();
}

//*************************************** */
//   Limits of a group of routes
//*************************************** */

/** The settings of a route limit (for example AI.RATE_LIMIT). */
export interface RouteRateLimitSettings {
    ENABLED: boolean;
    MAX_REQUESTS: number;
    WINDOW_SECONDS: number;
}

const namedLimiters = new Map<string, RateLimiterAbstract>();

/** The limiter of one group of routes (same store as SERVER.RATE_LIMIT.STORE, its own counters). */
function getNamedLimiter(name: string, maxRequests: number, windowSeconds: number): RateLimiterAbstract {
    const store = ConfigManager.getInstance().getConfig().SERVER.RATE_LIMIT?.STORE === "database" ? "database" : "memory";
    const dataSource = databaseForLimiter(store);
    const key = `${name}|${maxRequests}|${windowSeconds}|${dataSource !== null ? "database" : "memory"}`;
    let named = namedLimiters.get(key);
    if (!named) {
        named = dataSource !== null
            ? createDatabaseLimiter(dataSource, maxRequests, windowSeconds, `tenshi:${name}`)
            : new RateLimiterMemory({ points: maxRequests, duration: windowSeconds, keyPrefix: `tenshi:${name}` });
        namedLimiters.set(key, named);
    }
    return named;
}

/**
 * Counts one use of [key] in the named budget (for code that is not a route middleware, for example
 * "how many emails of this kind for this address"). Returns null while the key is inside its budget, or
 * the seconds until it may try again. An error of the limiter itself never refuses (returns null).
 */
export async function consumeNamedLimit(name: string, key: string, maxRequests: number, windowSeconds: number): Promise<number | null> {
    try {
        await getNamedLimiter(name, maxRequests, windowSeconds).consume(key);
    } catch (rejection) {
        if (rejection instanceof RateLimiterRes) {
            return Math.max(1, Math.ceil(rejection.msBeforeNext / 1000));
        }
    }
    return null;
}

/**
 * A stricter limit for a group of routes (on top of SERVER.RATE_LIMIT), counted per user when the
 * request has a JWT (StartMiddleware runs before the routes) and per client IP otherwise.
 * Expensive routes (AI calls cost tokens and time) get their own budget this way:
 *
 *     this.router.post("/ai/chat", routeRateLimit("ai", () => config.AI.RATE_LIMIT), handler);
 *
 * [settings] is read on every request, so a configuration change applies without restarting.
 */
export function routeRateLimit(name: string, settings: () => RouteRateLimitSettings) {
    return async function routeRateLimitMiddleware(req: Request, res: Response, next: NextFunction) {
        const current = settings();
        if (!current || current.ENABLED !== true) {
            return next();
        }
        const maxRequests = Number(current.MAX_REQUESTS) > 0 ? Number(current.MAX_REQUESTS) : 30;
        const windowSeconds = Number(current.WINDOW_SECONDS) > 0 ? Number(current.WINDOW_SECONDS) : 60;
        const userId = res.locals?.jwtData?.id;
        const key = userId !== undefined && userId !== null ? `user:${userId}` : `ip:${clientIpAddress(req)}`;

        try {
            await getNamedLimiter(name, maxRequests, windowSeconds).consume(key);
        } catch (rejection) {
            if (rejection instanceof RateLimiterRes) {
                res.set('Retry-After', String(Math.max(1, Math.ceil(rejection.msBeforeNext / 1000))));
                return tooManyRequests(res);
            }
            // An error of the limiter itself: never cut traffic because of it
        }
        next();
    };
}
