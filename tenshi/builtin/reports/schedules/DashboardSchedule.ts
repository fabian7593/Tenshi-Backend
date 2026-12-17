import { config } from "@TenshiJS/index";
import { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { identityCan, identityOfUser } from "@TenshiJS/rbac/UserIdentity";
import { ScheduleFile, ScheduleKind, SchedulePerson, ScheduleStop } from "@TenshiJS/schedules/ScheduleKinds";
import { EXPORT_FORMATS, ExportFormat, PeriodInput, readPeriodInput } from "@TenshiJS/builtin/reports/dtos/ReportDTO";
import { dashboardService } from "@TenshiJS/builtin/reports/services/DashboardService";
import { reportFile } from "@TenshiJS/builtin/reports/services/ReportFiles";
import { reportService } from "@TenshiJS/builtin/reports/services/ReportService";
import { ReportError } from "@TenshiJS/builtin/reports/utils/ReportErrors";
import { REPORT_USE_PERMISSION } from "@TenshiJS/builtin/reports/utils/ReportPermissions";

/*
    3.1.26: a dashboard that arrives by itself: a notice with its link and, when the person asks for it, the file. It has what that
    person may read at that hour: a chart they cannot see any more is left out of the file, as on the screen.
*/

/** A csv is one chart: a dashboard goes in the others. */
const FILES = EXPORT_FORMATS.filter(format => format !== "csv");
/** Above this the email would not arrive: only the link goes. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;

const viewerOf = (person: SchedulePerson): RequestViewer => ({ userId: person.userId, role: person.role, isAdmin: person.isAdmin, scope: "all" });

async function dashboardOf(person: SchedulePerson, id: string) {
    if (!(await identityCan(await identityOfUser(person.userId, person.organizationId), REPORT_USE_PERMISSION))) throw new ScheduleStop("not_available");
    const dashboard = await dashboardService().one(viewerOf(person), id);
    return { title: dashboard.title, widgets: dashboard.widgets ?? [] };
}

function formatOf(value: unknown): ExportFormat | null {
    if (value === undefined || value === null || value === "") return null;
    if (!(FILES as readonly unknown[]).includes(value)) throw ReportError.invalid(`"file" must be one of: ${FILES.join(", ")}`, "file", "invalid");
    return value as ExportFormat;
}

/** The address of the dashboard with the period of the schedule (the web keeps it in the address). */
function linkOf(id: string, period: PeriodInput | null): string {
    const query = period === null ? "" : `?${new URLSearchParams(Object.entries({ period: period.period, from: period.from, to: period.to }).filter((entry): entry is [string, string] => entry[1] !== null))}`;
    return `/reports/${encodeURIComponent(id)}${query}`;
}

export const dashboardSchedule: ScheduleKind = {
    kind: "dashboard",
    spends: false,
    files: FILES,
    isOn: () => isModuleActive("reports"),

    async check(person, targetId, options) {
        const { title } = await dashboardOf(person, targetId);
        const period = readPeriodInput(options);
        return { targetId, title, options: { ...(period ?? {}), file: formatOf(options.file) } };
    },

    async run(person, work) {
        const { title, widgets } = await dashboardOf(person, work.targetId);
        const period = readPeriodInput(work.options);
        const format = work.email && config.SCHEDULES.EMAIL_FILES ? formatOf(work.options.file) : null;
        let file: ScheduleFile | null = null;
        if (format !== null && widgets.length > 0) {
            const viewer = viewerOf(person);
            const results = await reportService().results(viewer, { items: widgets.map(({ id, query }) => ({ id, query })), period });
            const slow = results.some(item => item.problem === "too_slow" || item.problem === "failed");
            const items = widgets.filter(widget => results.some(item => item.id === widget.id && item.result !== null));
            // A file with half of the charts would say less than it seems: only the link
            if (!slow && items.length > 0) {
                const made = await reportFile(viewer, { format, title, items, period });
                if (made.bytes.length <= MAX_FILE_BYTES) file = { filename: made.name, content: made.bytes };
            }
        }
        return { status: "done", link: linkOf(work.targetId, period), title, file };
    },
};
