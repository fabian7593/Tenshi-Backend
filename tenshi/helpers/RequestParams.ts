import { Request } from "express";
import ConfigManager from "tenshi/config/ConfigManager";
import { structPagination } from "tenshi/objects/BodyResObject";
import { ListQuery, ListSpec, announceListWarnings, pageInMemory, parseListQuery } from "tenshi/generics/ListQuery";

/*
    Small readers of the URL of a request, shared by the module controllers that do not use the
    generic get_all / get_by_id routes (jobs, webhooks, payments, subscriptions).
*/

/** A path parameter that must be a positive whole number (/jobs/:id), or null. */
export function idParam(req: Request, name: string = "id"): number | null {
    const raw = String(req.params?.[name] ?? "");
    return /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : null;
}

/** A path parameter that is a UUID (/users/:id, /me/sessions/:id), or null. */
export function uuidParam(req: Request, name: string = "id"): string | null {
    const raw = String(req.params?.[name] ?? "");
    return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(raw) ? raw.toLowerCase() : null;
}

/** A query text, trimmed, or null when empty or missing. */
export function textQuery(value: unknown, maxLength: number = 200): string | null {
    return typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, maxLength) : null;
}

/** A query date (ISO 8601), null when missing, "invalid" when it is not a date. */
export function dateQuery(value: unknown): Date | null | "invalid" {
    const raw = textQuery(value);
    if (raw === null) return null;
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? "invalid" : parsed;
}

/** ?page= and ?size= with the same rules as every get_all (HTTP_REQUEST.PAGE_SIZE, SERVER.MAX_PAGE_SIZE). */
export function pageOf(req: Request): { page: number; size: number } {
    const config = ConfigManager.getInstance().getConfig();
    const page = parseInt(String(req.query?.page ?? ""), 10);
    const size = parseInt(String(req.query?.size ?? ""), 10);
    const maxPageSize = Number(config.SERVER.MAX_PAGE_SIZE) > 0 ? Number(config.SERVER.MAX_PAGE_SIZE) : 200;
    return {
        page: Number.isFinite(page) && page > 0 ? page : Number(config.HTTP_REQUEST.PAGE_OFFSET) || 1,
        size: Math.min(maxPageSize, Number.isFinite(size) && size > 0 ? size : Number(config.HTTP_REQUEST.PAGE_SIZE) || 50),
    };
}

/** The sort, search and filters of the request for the list [spec]. What the list does not allow is ignored and named in a Warning header. */
export function listQueryOf(req: Request, spec: ListSpec): ListQuery {
    const list = parseListQuery(req.query as Record<string, unknown>, spec);
    announceListWarnings(req.res, list);
    return list;
}

/** A list already in memory (the roles, the plans, the coupons) answered with the convention: the rows and the pagination block. */
export function memoryListOf<T extends Record<string, any>>(req: Request, rows: T[], spec: ListSpec): { rows: T[]; pagination: structPagination } {
    const maxPageSize = Number(ConfigManager.getInstance().getConfig().SERVER.MAX_PAGE_SIZE) > 0 ? Number(ConfigManager.getInstance().getConfig().SERVER.MAX_PAGE_SIZE) : 200;
    return pageInMemory(rows, listQueryOf(req, spec), req.query as Record<string, unknown>, maxPageSize);
}

/** The pagination block of the answer. */
export function paginationOf(total: number, page: number, size: number): structPagination {
    return { total, page, size, total_pages: Math.ceil(total / Math.max(1, size)) };
}
