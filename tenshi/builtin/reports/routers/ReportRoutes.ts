import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import { aiPieceGate } from "@TenshiJS/ai/AIFeatures";
import ReportController from "@TenshiJS/builtin/reports/controllers/ReportController";
import { REPORT_USE_PERMISSION } from "@TenshiJS/builtin/reports/utils/ReportPermissions";
import { WIDGET_SIZES } from "@TenshiJS/reports/Dashboards";
import { REPORT_CHARTS, REPORT_FILTERS, QUERY_LIMITS } from "@TenshiJS/reports/ReportQuery";
import { PERIODS_TEXT } from "@TenshiJS/reports/ReportPeriods";

/*
    The routes of the reports and the dashboards, with what each one reads and answers for the OpenAPI. The list of them is
    over the class, below.
*/

const TEXT = { type: "string" } as const;
const PERIOD = {
    period: { type: "string", description: `The time it is about (default: all): ${PERIODS_TEXT}` },
    from: { type: ["string", "null"], description: "Only with custom: the first day, YYYY-MM-DD" },
    to: { type: ["string", "null"], description: "Only with custom: the last day, YYYY-MM-DD" },
} as const;

/** A query, as the routes read it. Its names are the ones of GET /reports/catalog. */
const QUERY_PROPERTIES = {
    dataset: { type: "string", description: "What it is about: a dataset of GET /reports/catalog" },
    title: { type: "string", maxLength: QUERY_LIMITS.title, description: "A short title of the answer" },
    measures: { type: "array", maxItems: QUERY_LIMITS.measures, items: TEXT, description: "count, or sum, avg, min, max or distinct of a field: \"sum:credits\" (default: count)" },
    groups: { type: "array", maxItems: QUERY_LIMITS.groups, items: TEXT, description: "A field (\"person\") or a date with its step (\"date:day\", week, month, year)" },
    columns: { type: "array", maxItems: QUERY_LIMITS.columns, items: TEXT, description: "Without measures nor groups: the fields of a list of rows" },
    only: { type: "array", items: TEXT, description: "The short way to filter by the values of a choice: \"status:pending\" (several of one field: any of them)" },
    filters: {
        type: "array", maxItems: QUERY_LIMITS.filters, description: "Only the rows that fulfil all of them",
        items: { type: "object", required: ["field", "op"], properties: { field: TEXT, op: { type: "string", enum: [...REPORT_FILTERS] },
            value: { type: ["string", "number", "boolean", "array", "null"], items: { type: ["string", "number"] }, description: "A value, or a list of them with is and is_not; nothing with empty and not_empty" } } },
    },
    ...PERIOD,
    order: { type: ["object", "null"], properties: { by: TEXT, dir: { type: "string", enum: ["asc", "desc"] } }, description: "By a measure, a group or a column of the query" },
    limit: { type: ["integer", "null"], minimum: 1, description: "How many results, the first ones (REPORTS.MAX_ROWS at most)" },
    chart: { type: "string", enum: [...REPORT_CHARTS], description: "auto: by its shape" },
} as const;
const QUERY_SCHEMA = { type: "object", required: ["dataset"], properties: QUERY_PROPERTIES };

const QUERY = {
    dataset: "ai_usage", title: "", measures: ["sum:credits"], groups: ["person"], columns: [], filters: [], period: "this_month", from: null, to: null, order: null, limit: null, chart: "auto",
};
const RESULT = {
    query: QUERY, dataset: { name: "ai_usage", label: "Use of the AI" }, reach: "all", chart: "bar",
    columns: [{ key: "person", role: "group", type: "text", label: "Person", operation: null, grain: null },
              { key: "sum:credits", role: "measure", type: "number", label: "Credits", operation: "sum", grain: null }],
    rows: [["Member A", 320], ["Member B", 145]], previous: null, range: { from: "2026-12-01", to: "2026-12-31" }, zone: "UTC", truncated: false,
};
const WIDGET = { id: "credits", title: "Credits by person", size: "medium", query: QUERY };
const DASHBOARD = {
    id: "7", origin: "company", title: "Use of the AI", description: "Who uses the AI, and for what.", charts: 1, roles: null, shared_with_clients: false, can_edit: true,
    updated_by: "Example Owner", updated_date: "2026-12-15T15:20:00.000Z",
};
const DASHBOARD_BODY = {
    type: "object", required: ["scope", "title"],
    properties: {
        scope: { type: "string", enum: ["person", "space"], description: "person: mine; space: of the company (report.manage)" },
        title: { type: "string", minLength: 1, maxLength: 80 }, description: { type: "string", maxLength: 160 },
        widgets: { type: "array", description: "Its charts, in order (REPORTS.MAX_WIDGETS at most)", items: {
            type: "object", required: ["id", "title", "query"],
            properties: { id: { type: "string", pattern: "^[A-Za-z0-9_-]{1,40}$", description: "A name of the client for the chart" }, title: { type: "string", minLength: 1, maxLength: 120 },
                          size: { type: "string", enum: [...WIDGET_SIZES] }, query: QUERY_SCHEMA } } },
        roles: { type: ["array", "null"], items: TEXT, description: "Only of the company: the codes of the roles that see it (null: everybody)" },
        shared_with_clients: { type: ["boolean", "null"], description: "Only an agency: its client workspaces see it too, each one with its own data" },
    },
};
const DASHBOARD_EXAMPLE = { scope: "space", title: "Use of the AI", description: "Who uses the AI, and for what.", widgets: [WIDGET], roles: null };

/**
 * 3.1.25, the reports and the dashboards (module reports). Every route needs report.use; what a person may ask is the catalog:
 * the datasets their own permissions open, always in their company.
 *
 *   GET    /reports/catalog              what I may ask: datasets, fields, values, and whether the AI helps
 *   POST   /reports/query                { dataset, measures, groups, filters, period... }: the answer of one query
 *   POST   /reports/results              { items: [{ id, query }], period? }: the charts of a dashboard at once
 *   POST   /reports/draft                { question, current?, tier? }: a question in words as a query, already run (credits)
 *   POST   /reports/export               { format, title, items, period? }: csv, xlsx, pdf or pptx
 *   GET    /reports/dashboards           the ones I see: mine, of the company, of the agency and of the application
 *   GET    /reports/dashboards/:id       one, with its charts
 *   POST   /reports/dashboards           one of mine, or of the company (report.manage)
 *   PUT    /reports/dashboards/:id       the whole dashboard again
 *   DELETE /reports/dashboards/:id
 */
export default class ReportRoutes extends GenericRoutes {
    constructor() {
        super(new ReportController(), "/reports");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).requirePermission(REPORT_USE_PERMISSION).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as ReportController;
        // Each query reads the database: its own limit. A question to the AI also has the one of the AI
        const limit = routeRateLimit("reports", () => config.REPORTS.RATE_LIMIT);
        const aiLimit = routeRateLimit("ai", () => config.AI.RATE_LIMIT);

        this.router.get(`${base}/catalog`, (req: Request, res: Response) => controller().getCatalog(this.handler(req, res, "getReportCatalog")));
        this.describe("get", `${base}/catalog`, {
            summary: "What I may ask the data",
            description: "3.1.25: the datasets my permissions open here, in my language. reach own: only my rows (I may not see the others). A field has its type "
                + "(text, choice with its values, number, money, date, boolean) and sensitive (never sent to a model). date: the one the periods use. "
                + "ai: whether the AI writes queries from a question (POST /reports/draft).",
            responseExample: {
                datasets: [{ name: "ai_usage", label: "Use of the AI", description: "Each time the AI worked: who asked, for what, and the credits it spent", reach: "all", date: "date",
                             fields: [{ name: "person", label: "Person", type: "text", choices: null, sensitive: false },
                                      { name: "tier", label: "Level", type: "choice", choices: [{ value: "standard", label: "Standard" }], sensitive: false },
                                      { name: "credits", label: "Credits", type: "number", choices: null, sensitive: false },
                                      { name: "date", label: "Date", type: "date", choices: null, sensitive: false }] }],
                ai: true, time_zone: "UTC", limits: { rows: 1000, export_rows: 10000, widgets: 20 },
            },
        });

        this.router.post(`${base}/query`, limit, (req: Request, res: Response) => controller().query(this.handler(req, res, "reportQuery")));
        this.describe("post", `${base}/query`, {
            summary: "Ask the data",
            description: "3.1.25: one query with names of GET /reports/catalog, run with my permissions and only with the data of my company. 400 (reason report_query) "
                + "names the part that is wrong and what there is. A choice answers its label; an amount is in minor units with its currency in the column currency: "
                + "two currencies are never added. previous: for one number with a period, the same in the period before. 503 (reason report_too_slow) when the "
                + "database stopped it (REPORTS.TIMEOUT_MS). for_model true answers it as a model reads it, without the sensitive fields.",
            errors: [503],
            body: { ...QUERY_SCHEMA, properties: { ...QUERY_PROPERTIES, for_model: { type: "boolean", description: "As a model reads it: rows with the names of their columns, without sensitive fields" } } },
            example: { dataset: "ai_usage", measures: ["sum:credits"], groups: ["person"], period: "this_month" }, responseExample: RESULT,
        });

        this.router.post(`${base}/results`, limit, (req: Request, res: Response) => controller().results(this.handler(req, res, "reportResults")));
        this.describe("post", `${base}/results`, {
            summary: "The answers of the charts of a dashboard",
            description: "3.1.25: several queries at once, each one with its result or its problem: invalid (what it asks changed), no_access (I may not read that data here), "
                + "too_slow or failed. period (with from and to): over the one of each chart.",
            body: { type: "object", required: ["items"], properties: {
                items: { type: "array", minItems: 1, items: { type: "object", required: ["id", "query"], properties: { id: TEXT, query: QUERY_SCHEMA } } }, ...PERIOD } },
            example: { items: [{ id: "credits", query: QUERY }], period: "last_30_days" },
            responseExample: { items: [{ id: "credits", result: RESULT, problem: null }, { id: "paid", result: null, problem: "no_access" }] },
        });

        this.router.post(`${base}/draft`, limit, aiLimit, aiPieceGate("reports"), (req: Request, res: Response) => controller().draft(this.handler(req, res, "reportDraft")));
        this.describe("post", `${base}/draft`, {
            summary: "A question in words as a chart",
            description: "3.1.25: the AI writes the query, and the application checks it and runs it. The model gets the names of the data I may ask, never a row nor a sensitive field. "
                + "current: the query on the screen, to change it (\"now by week\"). result null with its reason: not_in_data (the data does not have it) or not_understood. "
                + "It spends credits. 403 when the plan does not include the piece reports.",
            errors: [402, 403, 404, 422, 503],
            body: { type: "object", required: ["question"], properties: {
                question: { type: "string", minLength: 1, maxLength: 500 }, current: { ...QUERY_SCHEMA, type: ["object", "null"] }, tier: { type: "string", enum: ["standard", "advanced"] } } },
            example: { question: "Who used the AI the most this month?" },
            responseExample: { result: RESULT, reason: null, usage: { input_tokens: 900, output_tokens: 80, total_tokens: 980 }, model: "fake-chat" },
        });

        this.router.post(`${base}/export`, limit, (req: Request, res: Response) => controller().export(this.handler(req, res, "reportExport")));
        this.describe("post", `${base}/export`, {
            summary: "Download charts as a file",
            description: "3.1.25: csv (one chart), xlsx (a sheet per chart, each cell with its type), pdf or pptx (the drawing and its numbers, with the name and the color of the "
                + "company). The queries run again with my permissions. A text that begins with = + - or @ never runs as a formula. The answer is the file itself.",
            errors: [503], responseContentType: "application/octet-stream",
            body: { type: "object", required: ["format", "title", "items"], properties: {
                format: { type: "string", enum: ["csv", "xlsx", "pdf", "pptx"] }, title: { type: "string", minLength: 1, maxLength: 120 },
                items: { type: "array", minItems: 1, items: { type: "object", required: ["id", "title", "query"], properties: { id: TEXT, title: TEXT, query: QUERY_SCHEMA } } }, ...PERIOD } },
            example: { format: "xlsx", title: "Use of the AI", items: [{ id: "credits", title: "Credits by person", query: QUERY }] },
        });

        this.router.get(`${base}/dashboards`, (req: Request, res: Response) => controller().getDashboards(this.handler(req, res, "getReportDashboards")));
        this.describe("get", `${base}/dashboards`, {
            summary: "The dashboards I see",
            description: "3.1.25: origin mine (only mine, in this company), company (written by who has report.manage, for everybody or for the roles in roles), agency (shared by the "
                + "agency of this client workspace, read only, with the data of here) and app (of the application, in my language, with the charts I may read). "
                + "can_manage: I write the ones of the company; can_share: an agency.",
            responseExample: { dashboards: [DASHBOARD], can_manage: true, can_share: false, roles: [{ code: "admin", name: "Administrator" }], limits: { mine: 30, company: 50, widgets: 20 } },
        });

        this.router.get(`${base}/dashboards/:id`, (req: Request, res: Response) => controller().getDashboard(this.handler(req, res, "getReportDashboard")));
        this.describe("get", `${base}/dashboards/:id`, {
            summary: "One dashboard with its charts",
            description: "3.1.25: what each chart asks; POST /reports/results answers them. The id of one of the application is its name. 404 when I do not see it.",
            errors: [404], responseExample: { ...DASHBOARD, widgets: [WIDGET] },
        });

        this.router.post(`${base}/dashboards`, (req: Request, res: Response) => controller().addDashboard(this.handler(req, res, "addReportDashboard")));
        this.describe("post", `${base}/dashboards`, {
            summary: "Make a dashboard: mine, or of the company",
            description: "3.1.25: scope person (mine) or space (of the company: needs report.manage, 403, and companies, 409 in single mode). Each query is checked with what I may ask. "
                + "409 (reason too_many_dashboards) over REPORTS.MAX_PERSON or MAX_COMPANY. One of the company is audited (report_dashboard.created).",
            errors: [403, 409], body: DASHBOARD_BODY, example: DASHBOARD_EXAMPLE, responseExample: { ...DASHBOARD, widgets: [WIDGET] },
        });

        this.router.put(`${base}/dashboards/:id`, (req: Request, res: Response) => controller().putDashboard(this.handler(req, res, "putReportDashboard")));
        this.describe("put", `${base}/dashboards/:id`, {
            summary: "Change a dashboard of mine or of the company",
            description: "3.1.25: the whole dashboard again; its scope does not change. A chart that did not change is kept even when I may not read its data. 404 when I do not see it, 403 "
                + "when I only look at it. Audited when it is of the company (report_dashboard.updated).",
            errors: [403, 404], body: DASHBOARD_BODY, example: DASHBOARD_EXAMPLE, responseExample: { ...DASHBOARD, widgets: [WIDGET] },
        });

        this.router.delete(`${base}/dashboards/:id`, (req: Request, res: Response) => controller().deleteDashboard(this.handler(req, res, "deleteReportDashboard")));
        this.describe("delete", `${base}/dashboards/:id`, {
            summary: "Delete a dashboard of mine or of the company",
            description: "3.1.25: the data stays, only the dashboard goes. Audited when it is of the company (report_dashboard.deleted).",
            errors: [403, 404], responseExample: { id: "7", deleted: true },
        });
    }
}
