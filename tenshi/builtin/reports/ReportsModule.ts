import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { config } from "@TenshiJS/index";
import { ReportDashboard } from "@TenshiJS/entity/ReportDashboard";
import { ToolPerson, defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { identityOfUser } from "@TenshiJS/rbac/UserIdentity";
import { isSuperAdminRole } from "@TenshiJS/rbac/SuperAdmin";
import { TEMPLATE_DASHBOARDS, registerDashboard } from "@TenshiJS/reports/Dashboards";
import { DatasetView, datasetsFor } from "@TenshiJS/reports/Datasets";
import { readWrittenQuery } from "@TenshiJS/reports/ReportDraft";
import { ReportQueryError, describeDatasets, reportToolSchema } from "@TenshiJS/reports/ReportQuery";
import { registerScheduleKind } from "@TenshiJS/schedules/ScheduleKinds";
import { dashboardSchedule } from "@TenshiJS/builtin/reports/schedules/DashboardSchedule";
import ReportRoutes from "@TenshiJS/builtin/reports/routers/ReportRoutes";
import { reportPrivacyHandler } from "@TenshiJS/builtin/reports/privacy/ReportPrivacy";
import { toolMayAsk } from "@TenshiJS/builtin/reports/services/ReportService";
import { REPORT_MANAGE_PERMISSION, REPORT_USE_PERMISSION } from "@TenshiJS/builtin/reports/utils/ReportPermissions";

/** What a model may ask for [person] (without the sensitive fields), or nothing. */
async function datasetsOfTool(person: ToolPerson): Promise<DatasetView[]> {
    const identity = await identityOfUser(person.userId, person.organizationId);
    if (identity === null) return [];
    return datasetsFor({ userId: person.userId, role: identity.role ?? null, isAdmin: isSuperAdminRole(identity.role), organizationId: person.organizationId, language: person.language }, true);
}

/**
 * Module reports (3.1.25): ask the data of the SaaS without writing SQL, by hand, in words (the AI writes the query) or in the
 * chat, and keep the charts in dashboards. What can be asked is what the modules declare (datasets of defineModule), each one
 * with its permission; see tenshi/reports.
 */
export const reportsModule = defineModule({
    name: "reports",
    version: "2.0.0",
    description: "Reports and dashboards over the data the modules open, by hand or asked in words",
    routes: () => [new ReportRoutes()],
    disabledMessage: ConstMessagesJson.REPORTS_DISABLED,
    entities: [ReportDashboard],
    migrations: [coreModuleMigrationsDir("reports")],
    // The dashboards Tenshi brings (REPORTS.TEMPLATES says which are on)
    onLoad: () => {
        for (const dashboard of TEMPLATE_DASHBOARDS) registerDashboard(dashboard);
        // 3.1.26: a dashboard may arrive by itself (module schedules)
        registerScheduleKind(dashboardSchedule);
    },
    privacy: [reportPrivacyHandler],
    permissions: [
        { key: REPORT_USE_PERMISSION, grantTo: ["admin", "client"], description: "Use the reports: ask the data one may read, see the dashboards and make one's own" },
        {
            key: REPORT_MANAGE_PERMISSION, scope: "organization", grantTo: ["admin", "owner"],
            description: "Write the dashboards of the company, the ones its people see (POST, PUT and DELETE /reports/dashboards)",
        },
    ],
    auditedActions: ["report_dashboard.created", "report_dashboard.updated", "report_dashboard.deleted"],
    mcpTools: [
        {
            name: "report_query", operation: "POST /reports/query", permission: REPORT_USE_PERMISSION, readOnly: true, fixed: { for_model: true },
            description: "Answer a question about the data of the application with numbers: how many, how much, who, by month. The person also sees the answer as a chart.",
            // The data each person may ask, and nothing when the AI may not write reports for them
            prepare: async person => {
                if (!(await toolMayAsk(person.userId))) return null;
                const datasets = await datasetsOfTool(person);
                if (datasets.length === 0) return null;
                return {
                    description: "Answer a question about the data of the application with numbers: how many, how much, who, which, by month. Use it for totals, counts, "
                        + `rankings and changes along the time. The person also sees the answer as a chart.\nThe data:\n${describeDatasets(datasets)}`,
                    inputSchema: reportToolSchema(datasets),
                };
            },
            // The query, never the answer: opened another day it is asked again with the permissions of who looks
            card: async (args, person) => {
                try {
                    return { kind: "report", data: { query: readWrittenQuery(args, await datasetsOfTool(person), config.REPORTS.MAX_ROWS) } };
                } catch (error) {
                    if (error instanceof ReportQueryError) return null;
                    throw error;
                }
            },
        },
    ],
});
