import { Request } from "express";

/**
 * Whether the client asked for JSON (Accept: application/json) instead of a web page. A request without an Accept
 * header, or one that prefers HTML (a browser opening a link of an email), is not JSON.
 */
export function acceptsJson(req: Pick<Request, "accepts">): boolean {
    return req.accepts(["html", "json"]) === "json";
}
