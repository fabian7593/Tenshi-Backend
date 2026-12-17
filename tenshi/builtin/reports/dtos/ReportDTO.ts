import { config } from "@TenshiJS/index";
import { AITier } from "@TenshiJS/ai/AITiers";
import { readTier } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { ReportError } from "@TenshiJS/builtin/reports/utils/ReportErrors";
import { WIDGET_SIZES, WidgetSize } from "@TenshiJS/reports/Dashboards";
import { PERIODS_TEXT, ReportPeriod, dayOf, periodOf } from "@TenshiJS/reports/ReportPeriods";

/* 3.1.25: what the routes of the reports read. A query is checked by readReportQuery (tenshi/reports/ReportQuery.ts). */

export const DASHBOARD_LIMITS = { title: 80, description: 160, widgetTitle: 120, roles: 50, question: 500 } as const;
export const DASHBOARD_SCOPES = ["space", "person"] as const;
export type DashboardScope = typeof DASHBOARD_SCOPES[number];
export const EXPORT_FORMATS = ["csv", "xlsx", "pdf", "pptx"] as const;
export type ExportFormat = typeof EXPORT_FORMATS[number];

/** A chart of a dashboard before its query is checked. */
export interface WidgetInput {
    id: string;
    title: string;
    size: WidgetSize;
    query: unknown;
}

export interface DashboardInput {
    scope: DashboardScope;
    title: string;
    description: string;
    widgets: WidgetInput[];
    /** The codes of the roles that see it (null: everybody) */
    roles: string[] | null;
    /** null: not sent */
    sharedWithClients: boolean | null;
}

/** The period of a whole dashboard, over the one of each chart. */
export interface PeriodInput {
    period: ReportPeriod;
    from: string | null;
    to: string | null;
}

export interface ResultsInput {
    items: Array<{ id: string; query: unknown }>;
    period: PeriodInput | null;
}

export interface DraftInput {
    question: string;
    /** The query on the screen, when the question changes it ("now by week") */
    current: unknown | null;
    tier: AITier;
}

export interface ExportInput {
    format: ExportFormat;
    title: string;
    items: Array<{ id: string; title: string; query: unknown }>;
    period: PeriodInput | null;
}

const WIDGET_ID = /^[A-Za-z0-9_-]{1,40}$/;

function text(raw: unknown, field: string, max: number, required: boolean): string {
    if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) {
        if (required) throw ReportError.invalid(`"${field}" is required`, field, "required");
        return "";
    }
    if (typeof raw !== "string") throw ReportError.invalid(`"${field}" must be a text`, field, "invalid");
    const value = raw.replace(/\s+/g, " ").trim();
    if (value.length > max) throw ReportError.invalid(`"${field}" must have at most ${max} characters`, field, "too_long", { max });
    return value;
}

function listOf(raw: unknown, field: string, min: number): Array<Record<string, unknown>> {
    const max = config.REPORTS.MAX_WIDGETS;
    if (!Array.isArray(raw) || raw.some(item => item === null || typeof item !== "object" || Array.isArray(item))) {
        throw ReportError.invalid(`"${field}" must be a list of charts`, field, raw === undefined || raw === null ? "required" : "invalid");
    }
    if (raw.length < min || raw.length > max) throw ReportError.invalid(`"${field}" has from ${min} to ${max} charts`, field, "out_of_range", { min, max });
    const ids = raw.map(item => String((item as Record<string, unknown>).id ?? ""));
    if (ids.some(id => !WIDGET_ID.test(id)) || new Set(ids).size !== ids.length) {
        throw ReportError.invalid(`Each chart of "${field}" needs its own id (letters, digits, "_" and "-")`, field, "invalid");
    }
    return raw as Array<Record<string, unknown>>;
}

function readRoles(raw: unknown): string[] | null {
    if (raw === undefined || raw === null) return null;
    if (!Array.isArray(raw) || raw.some(code => typeof code !== "string" || code.trim() === "")) {
        throw ReportError.invalid('"roles" must be a list of role codes (null: everybody)', "roles", "invalid");
    }
    const codes = [...new Set(raw.map(code => String(code).trim()))];
    if (codes.length === 0) throw ReportError.invalid("Choose at least one role", "roles", "required");
    if (codes.length > DASHBOARD_LIMITS.roles) throw ReportError.invalid(`At most ${DASHBOARD_LIMITS.roles} roles`, "roles", "too_long", { max: DASHBOARD_LIMITS.roles });
    return codes;
}

/** The body of POST /reports/dashboards and PUT /reports/dashboards/:id. */
export function readDashboardInput(body: any): DashboardInput {
    const scope = body?.scope;
    if (!(DASHBOARD_SCOPES as readonly unknown[]).includes(scope)) {
        throw ReportError.invalid('"scope" must be space (of the company) or person (mine)', "scope", scope === undefined || scope === null ? "required" : "invalid");
    }
    const widgets = listOf(body?.widgets ?? [], "widgets", 0).map((item): WidgetInput => {
        const size = item.size ?? "medium";
        if (!(WIDGET_SIZES as readonly unknown[]).includes(size)) throw ReportError.invalid(`The size of a chart is one of: ${WIDGET_SIZES.join(", ")}`, "widgets", "invalid");
        return { id: String(item.id), title: text(item.title, "widgets", DASHBOARD_LIMITS.widgetTitle, true), size: size as WidgetSize, query: item.query };
    });
    const input: DashboardInput = {
        scope, title: text(body?.title, "title", DASHBOARD_LIMITS.title, true), description: text(body?.description, "description", DASHBOARD_LIMITS.description, false),
        widgets, roles: readRoles(body?.roles), sharedWithClients: null,
    };
    const shared = body?.shared_with_clients;
    if (shared !== undefined && shared !== null) {
        if (typeof shared !== "boolean") throw ReportError.invalid('"shared_with_clients" must be true or false', "shared_with_clients", "invalid");
        input.sharedWithClients = shared;
    }
    if (scope === "person" && (input.roles !== null || input.sharedWithClients !== null)) {
        throw ReportError.invalid("Only a dashboard of the company has roles or is shared", input.roles !== null ? "roles" : "shared_with_clients", "invalid");
    }
    return input;
}

/** "period", "from" and "to" for a whole dashboard, or null: each chart has its own. */
export function readPeriodInput(body: any): PeriodInput | null {
    const raw = body?.period;
    if (raw === undefined || raw === null || raw === "") return null;
    const period = typeof raw === "string" ? periodOf(raw) : null;
    if (period === null) throw ReportError.invalid(`"period" must be one of: ${PERIODS_TEXT}`, "period", "invalid");
    if (period !== "custom") return { period, from: null, to: null };
    const day = (name: "from" | "to"): string | null => {
        const value = body?.[name];
        if (value === undefined || value === null || value === "") return null;
        if (typeof value !== "string" || dayOf(value, "UTC") === null) throw ReportError.invalid(`"${name}" must be a day written YYYY-MM-DD`, name, "invalid");
        return value.trim();
    };
    const [from, to] = [day("from"), day("to")];
    if (from === null && to === null) throw ReportError.invalid("A custom period needs from, to or both", "from", "required");
    if (from !== null && to !== null && from > to) throw ReportError.invalid('"to" must not be before "from"', "to", "invalid");
    return { period: "custom", from, to };
}

/** The body of POST /reports/results { items: [{ id, query }], period?, from?, to? }. */
export function readResultsInput(body: any): ResultsInput {
    return { items: listOf(body?.items, "items", 1).map(item => ({ id: String(item.id), query: item.query })), period: readPeriodInput(body) };
}

/** The body of POST /reports/draft { question, current?, tier? }. */
export function readDraftInput(body: any): DraftInput {
    const current = body?.current ?? null;
    if (current !== null && (typeof current !== "object" || Array.isArray(current))) throw ReportError.invalid('"current" must be a query', "current", "invalid");
    return { question: text(body?.question, "question", DASHBOARD_LIMITS.question, true), current, tier: readTier(body) };
}

/** The body of POST /reports/export { format, title, items: [{ id, title, query }], period? }. */
export function readExportInput(body: any): ExportInput {
    const format = body?.format;
    if (!(EXPORT_FORMATS as readonly unknown[]).includes(format)) {
        throw ReportError.invalid(`"format" must be one of: ${EXPORT_FORMATS.join(", ")}`, "format", format === undefined || format === null ? "required" : "invalid");
    }
    const items = listOf(body?.items, "items", 1).map(item => ({ id: String(item.id), title: text(item.title, "items", DASHBOARD_LIMITS.widgetTitle, true), query: item.query }));
    if (format === "csv" && items.length > 1) throw ReportError.invalid("A CSV file has one chart: use xlsx for several", "format", "invalid");
    return { format, title: text(body?.title, "title", DASHBOARD_LIMITS.widgetTitle, true), items, period: readPeriodInput(body) };
}
