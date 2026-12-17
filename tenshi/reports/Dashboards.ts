import type { ReportPeriod } from "tenshi/reports/ReportPeriods";
import type { ReportChart, ReportFilter } from "tenshi/reports/ReportQuery";

/*
    3.1.25: the dashboards of the SaaS, in its code. Each module registers its own when it loads (onLoad of defineModule):

        registerDashboard({
            name: "sales", title: "Sales", description: "What was sold, and to whom.",
            widgets: [
                { key: "sold", title: "Sold", query: { dataset: "orders", measures: ["sum:total"], period: "this_month" } },
                { key: "days", title: "Sold by day", size: "wide", query: { dataset: "orders", measures: ["sum:total"], groups: ["created:day"], period: "last_30_days" } },
            ],
        });

    A person sees the charts whose data they may read; a dashboard with none of them is not shown. Its texts in each language
    are in the area "reports": dashboards.<name>.title, .description and .widgets.<key>; these English ones are the fallback.
*/

/** How wide a chart is: a third of the row, half of it, or all of it. */
export const WIDGET_SIZES = ["small", "medium", "wide"] as const;
export type WidgetSize = typeof WIDGET_SIZES[number];

/** A query as it is written in the code: what is left out has its usual value. */
export interface WrittenQuery {
    dataset: string;
    measures?: string[];
    groups?: string[];
    columns?: string[];
    filters?: ReportFilter[];
    period?: ReportPeriod;
    order?: { by: string; dir: "asc" | "desc" };
    limit?: number;
    chart?: ReportChart;
}

export interface DashboardDefinition {
    /** Lowercase letters, digits and "-" (its id in the API) */
    name: string;
    title: string;
    description: string;
    widgets: Array<{ key: string; title: string; size?: WidgetSize; query: WrittenQuery }>;
    /** A dashboard of Tenshi, on while its name is in REPORTS.TEMPLATES */
    template?: boolean;
}

/** The name of a dashboard of the SaaS: it begins with a letter, so it is never the id of a stored one. */
export const DASHBOARD_NAME = /^[a-z][a-z0-9-]{0,59}$/;

const definitions = new Map<string, DashboardDefinition>();

/** Registers a dashboard of the SaaS (safe to call again with the same one). */
export function registerDashboard(definition: DashboardDefinition): void {
    if (!DASHBOARD_NAME.test(definition.name)) throw new Error(`A dashboard needs a name of lowercase letters, digits and "-": "${definition.name}"`);
    const keys = definition.widgets.map(widget => widget.key);
    if (keys.length === 0 || new Set(keys).size !== keys.length || keys.some(key => !DASHBOARD_NAME.test(key))) {
        throw new Error(`The dashboard "${definition.name}" needs charts, each one with its own key of lowercase letters, digits and "-"`);
    }
    definitions.set(definition.name, definition);
}

export function registeredDashboards(): DashboardDefinition[] {
    return [...definitions.values()];
}

/** Takes one away (tests). */
export function removeDashboard(name: string): void {
    definitions.delete(name);
}

/**
 * The dashboards of Tenshi (REPORTS.TEMPLATES): the team, the use of the AI and, for the super admin, the platform. No title
 * names a period: who looks at them chooses another one.
 */
export const TEMPLATE_DASHBOARDS: DashboardDefinition[] = [
    {
        name: "team", template: true, title: "The team", description: "Who is in the company, with which role, and how it grows.",
        widgets: [
            { key: "people", title: "People in the team", query: { dataset: "members", measures: ["count"], filters: [{ field: "status", op: "is", value: "active" }] } },
            { key: "waiting", title: "Invitations without an answer", query: { dataset: "invitations", measures: ["count"], filters: [{ field: "status", op: "is", value: "pending" }] } },
            { key: "roles", title: "People by role", query: { dataset: "members", measures: ["count"], groups: ["role"] } },
            { key: "growth", title: "People who joined, by month", size: "wide", query: { dataset: "members", measures: ["count"], groups: ["joined:month"], period: "last_12_months" } },
            { key: "last", title: "The last to join", size: "wide", query: { dataset: "members", columns: ["person", "role", "joined", "last_used"], limit: 10 } },
        ],
    },
    {
        name: "ai-usage", template: true, title: "Use of the AI", description: "The credits of the AI: who uses them and for what.",
        widgets: [
            { key: "credits", title: "Credits used", query: { dataset: "ai_usage", measures: ["sum:credits"], period: "this_month" } },
            { key: "people", title: "People who used it", query: { dataset: "ai_usage", measures: ["distinct:person"], period: "this_month" } },
            { key: "purpose", title: "Credits by use", query: { dataset: "ai_usage", measures: ["sum:credits"], groups: ["purpose"], period: "this_month" } },
            { key: "days", title: "Credits by day", size: "wide", query: { dataset: "ai_usage", measures: ["sum:credits"], groups: ["date:day"], period: "last_30_days" } },
            { key: "person", title: "Credits by person", size: "wide", query: { dataset: "ai_usage", measures: ["sum:credits"], groups: ["person"], period: "this_month", limit: 10 } },
        ],
    },
    {
        name: "platform", template: true, title: "The platform", description: "Companies, subscriptions, payments and the cost of the AI.",
        widgets: [
            { key: "companies", title: "Active companies", query: { dataset: "companies", measures: ["count"], filters: [{ field: "status", op: "is", value: "active" }] } },
            { key: "accounts", title: "New accounts", query: { dataset: "accounts", measures: ["count"], period: "this_month" } },
            { key: "plans", title: "Subscriptions by plan", query: { dataset: "subscriptions", measures: ["count"], groups: ["plan"], filters: [{ field: "status", op: "is", value: ["active", "trialing"] }] } },
            { key: "paid", title: "Paid by month", size: "wide", query: { dataset: "payments_all", measures: ["sum:amount"], groups: ["created:month"], period: "last_12_months", filters: [{ field: "status", op: "is", value: "succeeded" }] } },
            { key: "growth", title: "New companies by month", size: "medium", query: { dataset: "companies", measures: ["count"], groups: ["created:month"], period: "last_12_months" } },
            { key: "cost", title: "Cost of the AI by company (USD)", size: "medium", query: { dataset: "ai_usage_all", measures: ["sum:cost"], groups: ["company"], period: "this_month", limit: 10 } },
        ],
    },
];
