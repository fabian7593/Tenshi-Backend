import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController, { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";
import { ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { ReportDashboard } from "@TenshiJS/entity/ReportDashboard";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { answerForModel } from "@TenshiJS/reports/ReportWords";
import { readDashboardInput, readDraftInput, readExportInput, readResultsInput } from "@TenshiJS/builtin/reports/dtos/ReportDTO";
import { dashboardService } from "@TenshiJS/builtin/reports/services/DashboardService";
import { reportFile } from "@TenshiJS/builtin/reports/services/ReportFiles";
import { reportService } from "@TenshiJS/builtin/reports/services/ReportService";
import { REPORT_RULES } from "@TenshiJS/builtin/reports/utils/ReportErrors";

/** 3.1.25: the reports and the dashboards. What each person may ask is decided by the catalog (tenshi/reports), not here. */
export default class ReportController extends ActionController {

    constructor() {
        super(ReportDashboard);
    }

    private answer(reqHandler: RequestHandler, work: (viewer: RequestViewer) => Promise<unknown>, message: string = ConstHTTPRequest.GET_BY_ID_SUCCESS): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => httpExec.successAction(await work(viewer), message));
    }

    /** GET /reports/catalog */
    getCatalog(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, viewer => reportService().catalog(viewer));
    }

    /** POST /reports/query { dataset, measures, groups, ... } (for_model: as a model reads it) */
    query(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, async viewer => {
            const { for_model: forModel, ...query } = reqHandler.getRequest().body ?? {};
            const person = await reportService().personOf(viewer);
            const result = await reportService().run(person, query, { forModel: forModel === true });
            return forModel === true ? answerForModel(result, person.language) : result;
        });
    }

    /** POST /reports/results { items, period? } */
    results(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, async viewer => ({ items: await reportService().results(viewer, readResultsInput(reqHandler.getRequest().body)) }));
    }

    /** POST /reports/draft { question, current?, tier? } */
    draft(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, viewer => reportService().draft(viewer, readDraftInput(reqHandler.getRequest().body)));
    }

    /** POST /reports/export { format, title, items, period? }: the file itself */
    export(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer }) => {
            const file = await reportFile(viewer, readExportInput(reqHandler.getRequest().body));
            const res = reqHandler.getResponse();
            res.setHeader("Content-Type", file.contentType);
            res.setHeader("Content-Disposition", `attachment; filename="${file.name}"`);
            res.setHeader("Content-Length", String(file.bytes.length));
            res.setHeader("Cache-Control", "private, no-store");
            res.status(200).end(file.bytes);
            return undefined;
        });
    }

    /** GET /reports/dashboards */
    getDashboards(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, viewer => dashboardService().view(viewer));
    }

    /** GET /reports/dashboards/:id */
    getDashboard(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, viewer => dashboardService().one(viewer, String(reqHandler.getRequest().params.id)));
    }

    /** POST /reports/dashboards */
    addDashboard(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, async viewer => {
            const input = readDashboardInput(reqHandler.getRequest().body);
            const dashboard = await dashboardService().create(viewer, input);
            await this.audit(reqHandler, "report_dashboard.created", dashboard.id, input);
            return dashboard;
        }, ConstHTTPRequest.INSERT_SUCCESS);
    }

    /** PUT /reports/dashboards/:id */
    putDashboard(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, async viewer => {
            const id = String(reqHandler.getRequest().params.id);
            const input = readDashboardInput(reqHandler.getRequest().body);
            const dashboard = await dashboardService().update(viewer, id, input);
            await this.audit(reqHandler, "report_dashboard.updated", id, input);
            return dashboard;
        }, ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** DELETE /reports/dashboards/:id */
    deleteDashboard(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, async viewer => {
            const id = String(reqHandler.getRequest().params.id);
            const { scope, title } = await dashboardService().remove(viewer, id);
            await this.audit(reqHandler, "report_dashboard.deleted", id, { scope, title });
            return { id, deleted: true };
        }, ConstHTTPRequest.DELETE_SUCCESS);
    }

    /** One of the company is audited: its title, who sees it, whether it is shared and how many charts. One of mine is only mine. */
    private async audit(reqHandler: RequestHandler, action: string, id: string,
                        dashboard: { scope: string; title: string; roles?: string[] | null; sharedWithClients?: boolean | null; widgets?: unknown[] }): Promise<void> {
        if (dashboard.scope !== "space") return;
        await recordAudit({
            action, entity: "report_dashboard", entityId: id, context: eventContextOf(reqHandler.getResponse()),
            changes: { title: dashboard.title, ...(dashboard.roles !== undefined ? { roles: dashboard.roles ?? "all" } : {}),
                       ...(dashboard.widgets !== undefined ? { charts: dashboard.widgets.length } : {}),
                       ...(dashboard.sharedWithClients !== undefined && dashboard.sharedWithClients !== null ? { shared_with_clients: dashboard.sharedWithClients } : {}) },
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, REPORT_RULES);
    }
}
