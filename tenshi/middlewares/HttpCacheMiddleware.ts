import { createHash } from "crypto";
import { Request, Response, NextFunction, RequestHandler } from "express";
import ConfigManager, { HttpCacheRule } from "tenshi/config/ConfigManager";
import { ConstGeneral } from "tenshi/consts/Const";

/*
    ETag and Cache-Control of the answers.

    The browser (or a proxy) can keep an answer and ask again with If-None-Match: when nothing changed
    the server answers 304 without a body. Two ways to turn it on for a route:

        this.router.get("/plans", httpCache({ maxAgeSeconds: 60, scope: "public" }), handler);

    or, without touching the code, a rule in CACHE.HTTP.RULES of the configuration (httpCacheRules()
    is mounted by the application and looks for the rule of every request):

        { "PATH": "/udc/*", "MAX_AGE_SECONDS": 30, "SCOPE": "private", "ETAG": true }

    What it does to an answer with a 2xx status of a GET or HEAD request:
     - ETag: a weak tag made from the body (when the rule asks for it), and 304 when If-None-Match has it;
     - Cache-Control: "public, max-age=N" or "private, max-age=N" ("no-cache" when N is 0: keep it, but
       ask before using it). An error answer always gets "no-store".
    A request that carries a JWT or an API key, or that the server authenticated, is a personal
    answer: it is NEVER "public", whatever the rule says. Without a rule, nothing changes (the implicit
    ETag of Express is off, see tenshi/app/App.ts: an ETag is something a route asks for).
*/

/** What a route asks for. */
export interface HttpCacheOptions {
    /** Seconds the answer may be reused without asking again (0 = ask every time) */
    maxAgeSeconds: number;
    /** "public" = any cache; "private" = only the browser of the user (default) */
    scope?: "public" | "private";
    /** Weak ETag and 304 (default true) */
    etag?: boolean;
}

/** A request of a user or of an application: its answer belongs to it alone. */
function isPersonal(req: Request, res: Response): boolean {
    return Boolean(req.headers[ConstGeneral.HEADER_AUTH] || req.headers[ConstGeneral.HEADER_API_KEY] || res.locals.jwtData);
}

/** The weak ETag of a body. */
export function etagOf(body: string | Buffer): string {
    return `W/"${createHash("sha1").update(body).digest("base64url")}"`;
}

/** Whether an If-None-Match header lists [etag] (weak comparison: "W/" does not count) or says "*". */
export function etagMatches(ifNoneMatch: string | undefined, etag: string): boolean {
    if (ifNoneMatch === undefined) return false;
    const bare = (tag: string) => tag.trim().replace(/^W\//, "");
    return ifNoneMatch.trim() === "*" || ifNoneMatch.split(",").some(tag => bare(tag) === bare(etag));
}

/** The value of Cache-Control for an answer. */
export function cacheControlOf(options: HttpCacheOptions, personal: boolean): string {
    const visibility = options.scope === "public" && !personal ? "public" : "private";
    const maxAge = Math.max(0, Math.floor(Number(options.maxAgeSeconds) || 0));
    return maxAge === 0 ? `${visibility}, no-cache` : `${visibility}, max-age=${maxAge}`;
}

/** Express middleware that sets the ETag and the Cache-Control of the answers of a route. */
export function httpCache(options: HttpCacheOptions): RequestHandler {
    return (req: Request, res: Response, next: NextFunction) => {
        // Only reads are kept by a browser: a POST answer is never cached
        if (req.method !== "GET" && req.method !== "HEAD") return next();
        const send = res.send.bind(res);
        res.send = ((body?: any) => {
            // One answer, one decision: later calls go straight to Express
            res.send = send;
            if (res.statusCode >= 400) {
                res.setHeader("Cache-Control", "no-store");
            } else if (res.statusCode >= 200 && res.statusCode < 300 && (typeof body === "string" || Buffer.isBuffer(body))) {
                res.setHeader("Cache-Control", cacheControlOf(options, isPersonal(req, res)));
                if (options.scope === "public") res.vary(`${ConstGeneral.HEADER_AUTH}, ${ConstGeneral.HEADER_API_KEY}`);
                if (options.etag !== false) {
                    const etag = etagOf(body);
                    res.setHeader("ETag", etag);
                    if (etagMatches(req.headers["if-none-match"], etag)) {
                        res.status(304);
                    }
                }
            }
            return send(body);
        }) as Response["send"];
        next();
    };
}

/** Whether [path] is the path of [rule] ("/plans") or below its prefix ("/udc/*"), ignoring a final "/". */
export function rulePathMatches(rule: string, path: string): boolean {
    const clean = (value: string) => value.length > 1 && value.endsWith("/") ? value.slice(0, -1) : value;
    if (rule.endsWith("/*")) {
        const prefix = rule.slice(0, -2);
        return path === prefix || path.startsWith(`${prefix}/`);
    }
    return clean(path) === clean(rule);
}

/** The first rule of CACHE.HTTP.RULES that fits a request, or undefined. */
export function findHttpCacheRule(method: string, path: string, rules: HttpCacheRule[]): HttpCacheRule | undefined {
    return rules.find(rule => rule.METHODS.includes(method.toUpperCase()) && rulePathMatches(rule.PATH, path));
}

/** Express middleware: applies the rule of CACHE.HTTP.RULES that fits the request (read on every request). */
export function httpCacheRules(): RequestHandler {
    return (req: Request, res: Response, next: NextFunction) => {
        const rule = findHttpCacheRule(req.method, req.path, ConfigManager.getInstance().getConfig().CACHE.HTTP.RULES);
        if (rule === undefined) return next();
        return httpCache({ maxAgeSeconds: rule.MAX_AGE_SECONDS, scope: rule.SCOPE, etag: rule.ETAG })(req, res, next);
    };
}
