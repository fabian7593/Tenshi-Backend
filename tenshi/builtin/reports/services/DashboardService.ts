import { config } from "@TenshiJS/index";
import { DashboardInput, WidgetInput } from "@TenshiJS/builtin/reports/dtos/ReportDTO";
import { reportService } from "@TenshiJS/builtin/reports/services/ReportService";
import { ReportError } from "@TenshiJS/builtin/reports/utils/ReportErrors";
import { REPORT_MANAGE_PERMISSION } from "@TenshiJS/builtin/reports/utils/ReportPermissions";
import {
    ItemOrigin, ItemRow, authorsOf, companyOfRequest, isAgencyRequest, itemsFor, jsonOf, mayWriteForCompany, rolesOfCompany, spaceOfRequest,
} from "@TenshiJS/builtin/organization/utils/CompanyItems";
import { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";
import { Language } from "@TenshiJS/i18n/Languages";
import { hasText, translate } from "@TenshiJS/i18n/Texts";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { DASHBOARD_NAME, DashboardDefinition, WidgetSize, registeredDashboards } from "@TenshiJS/reports/Dashboards";
import { DatasetView, datasetsFor } from "@TenshiJS/reports/Datasets";
import { ReportQuery, ReportQueryError, readReportQuery } from "@TenshiJS/reports/ReportQuery";

/*
    3.1.25, the dashboards (d36): a title and its charts.

        app       of the SaaS, written in its code (registerDashboard); each person sees the charts whose data they may read
        company   of the company, written by who has report.manage (admin and owner by default), for everybody or some roles
        agency    of the agency of this client workspace, when the agency shares it (read only here, with the data of here)
        mine      of the person, only theirs, in the company where they made it

    A dashboard keeps what each chart asks, never an answer: POST /reports/results asks it again with the permissions of who
    looks. A chart of the company that a person may not read says so, and the others go on.
*/

const COLUMNS = "id, space, scope, user_id, title, description, widgets, roles, shared_with_clients, updated_by, updated_date";
const ORDER: ItemOrigin[] = ["mine", "company", "agency", "app"];

/** A chart as a dashboard keeps it. */
export interface Widget {
    id: string;
    title: string;
    size: WidgetSize;
    query: ReportQuery;
}

interface DashboardRow extends ItemRow {
    title: string;
    description: string;
    widgets: string;
    shared_with_clients: number | boolean;
    updated_date: Date;
}

/** A dashboard found for a person, before it is shown. */
interface FoundDashboard {
    id: string;
    origin: ItemOrigin;
    title: string;
    description: string;
    widgets: Widget[];
    row: DashboardRow | null;
}

export class DashboardService {
    /** Whether [viewer] writes the dashboards of the company here (never without companies). */
    mayManage(viewer: RequestViewer): Promise<boolean> {
        return mayWriteForCompany(viewer, REPORT_MANAGE_PERMISSION);
    }

    /** The stored ones [viewer] sees: theirs, the ones of the company for their role and the ones of the agency. */
    private async rowsFor(viewer: RequestViewer): Promise<Array<{ row: DashboardRow; origin: ItemOrigin }>> {
        return itemsFor<DashboardRow>("report_dashboards", COLUMNS, viewer, await this.mayManage(viewer));
    }

    private written(row: DashboardRow, origin: ItemOrigin): FoundDashboard {
        return { id: String(row.id), origin, title: row.title, description: row.description, widgets: jsonOf<Widget[]>(row.widgets) ?? [], row };
    }

    /** A dashboard of the SaaS with the charts this person may read, or null when there are none (or it is not on). */
    private defined(definition: DashboardDefinition, datasets: DatasetView[], language: Language): FoundDashboard | null {
        if (definition.template === true && !config.REPORTS.TEMPLATES.includes(definition.name)) return null;
        const key = `dashboards.${definition.name}`;
        const textOf = (name: string, fallback: string) => (hasText("reports", `${key}.${name}`) ? translate(language, "reports", `${key}.${name}`) : fallback);
        const widgets = definition.widgets.flatMap((widget): Widget[] => {
            // A module that is off, or data this person may not read: the chart is not there
            if (!datasets.some(dataset => dataset.name === widget.query.dataset)) return [];
            try {
                return [{ id: widget.key, title: textOf(`widgets.${widget.key}`, widget.title), size: widget.size ?? "small",
                          query: readReportQuery(widget.query, datasets, config.REPORTS.MAX_ROWS) }];
            } catch (error) {
                if (error instanceof ReportQueryError) return [];
                throw error;
            }
        });
        if (widgets.length === 0) return null;
        return { id: definition.name, origin: "app", title: textOf("title", definition.title), description: textOf("description", definition.description), widgets, row: null };
    }

    private async find(viewer: RequestViewer): Promise<{ found: FoundDashboard[]; language: Language }> {
        const person = await reportService().personOf(viewer);
        const [rows, datasets] = await Promise.all([this.rowsFor(viewer), datasetsFor(person)]);
        const stored = rows.map(({ row, origin }) => this.written(row, origin));
        const app = registeredDashboards().map(definition => this.defined(definition, datasets, person.language)).filter((item): item is FoundDashboard => item !== null);
        return { found: [...stored, ...app].sort((a, b) => ORDER.indexOf(a.origin) - ORDER.indexOf(b.origin)), language: person.language };
    }

    /**
     * GET /reports/dashboards: the ones [viewer] sees, mine first; whether they write the ones of the company, the roles those
     * may be for and the limits.
     */
    async view(viewer: RequestViewer) {
        const [{ found, language }, canManage, isAgency] = await Promise.all([this.find(viewer), this.mayManage(viewer), isAgencyRequest()]);
        const authors = await authorsOf(found.flatMap(item => (item.origin === "company" && item.row !== null ? [item.row] : [])));
        return {
            dashboards: found.map(item => this.toResponse(item, canManage, authors, false)),
            can_manage: canManage,
            can_share: canManage && isAgency,
            roles: canManage ? await rolesOfCompany(language) : [],
            limits: { mine: config.REPORTS.MAX_PERSON, company: config.REPORTS.MAX_COMPANY, widgets: config.REPORTS.MAX_WIDGETS },
        };
    }

    /** GET /reports/dashboards/:id: one, with its charts. */
    async one(viewer: RequestViewer, id: string) {
        const [{ found }, canManage] = await Promise.all([this.find(viewer), this.mayManage(viewer)]);
        const item = found.find(candidate => candidate.id === id);
        if (item === undefined) throw ReportError.notFound("Dashboard");
        return this.toResponse(item, canManage, await authorsOf(item.origin === "company" && item.row !== null ? [item.row] : []), true);
    }

    private toResponse(item: FoundDashboard, canManage: boolean, authors: Map<string, string>, whole: boolean) {
        const canEdit = item.origin === "mine" || (item.origin === "company" && canManage);
        const ofCompany = item.origin === "company" && canEdit;
        return {
            id: item.id, origin: item.origin, title: item.title, description: item.description,
            charts: item.widgets.length,
            ...(whole ? { widgets: item.widgets } : {}),
            // Who sees it and whether the client workspaces use it: only for who writes it
            roles: ofCompany ? jsonOf<string[]>(item.row?.roles ?? null) : null,
            shared_with_clients: ofCompany ? Boolean(Number(item.row?.shared_with_clients ?? 0)) : null,
            can_edit: canEdit,
            updated_by: authors.get(item.row?.updated_by ?? "") ?? null,
            updated_date: item.row?.updated_date ?? null,
        };
    }

    /** The stored one [id] that [viewer] may change (404 when they do not see it, 403 when they only look at it). */
    private async editable(viewer: RequestViewer, id: string): Promise<DashboardRow> {
        if (DASHBOARD_NAME.test(id)) {
            await this.one(viewer, id);
            throw ReportError.forbidden("A dashboard of the application is changed in its code: copy it to change the copy");
        }
        const found = (await this.rowsFor(viewer)).find(item => String(item.row.id) === id);
        if (found === undefined) throw ReportError.notFound("Dashboard");
        if (found.origin === "agency") throw ReportError.forbidden("A dashboard of the agency is changed in the agency");
        if (found.origin === "company" && !(await this.mayManage(viewer))) {
            throw ReportError.forbidden(`Changing the dashboards of the company needs the permission ${REPORT_MANAGE_PERMISSION}`);
        }
        return found.row;
    }

    private async checkInput(viewer: RequestViewer, input: DashboardInput, language: Language): Promise<void> {
        if (input.scope !== "space") return;
        if (companyOfRequest() === null) throw ReportError.conflict("Without companies a dashboard is of the application (its code) or of each person");
        if (!(await this.mayManage(viewer))) throw ReportError.forbidden(`Writing the dashboards of the company needs the permission ${REPORT_MANAGE_PERMISSION}`);
        if (input.sharedWithClients !== null && !(await isAgencyRequest())) {
            throw ReportError.invalid("Only an agency shares its dashboards with its client workspaces", "shared_with_clients", "invalid");
        }
        if (input.roles !== null) {
            const known = new Set((await rolesOfCompany(language)).map(role => role.code));
            const unknown = input.roles.find(code => !known.has(code));
            if (unknown !== undefined) throw ReportError.invalid(`The company has no role "${unknown}"`, "roles", "invalid");
        }
    }

    /**
     * The charts of [input] with their queries checked. One that was already there and did not change ([before]) is kept as it
     * is: who edits the title of a dashboard never loses a chart of data they may not read.
     */
    private widgetsOf(input: WidgetInput[], datasets: DatasetView[], before: Widget[]): Widget[] {
        const ids = new Set<string>();
        return input.map(widget => {
            if (ids.has(widget.id)) throw ReportError.invalid(`Two charts have the id "${widget.id}"`, "widgets", "duplicate");
            ids.add(widget.id);
            const kept = before.find(item => item.id === widget.id);
            const same = kept !== undefined && sameQuery(kept.query, widget.query);
            return { id: widget.id, title: widget.title, size: widget.size,
                     query: same ? kept.query : { ...readReportQuery(widget.query, datasets, config.REPORTS.MAX_ROWS), title: "" } };
        });
    }

    /** POST /reports/dashboards: one of mine, or of the company (report.manage). */
    async create(viewer: RequestViewer, input: DashboardInput) {
        const person = await reportService().personOf(viewer);
        await this.checkInput(viewer, input, person.language);
        const widgets = this.widgetsOf(input.widgets, await datasetsFor(person), []);
        const space = spaceOfRequest();
        const owner = input.scope === "person" ? viewer.userId : null;
        const ds = await Database.getInstance();
        const [{ n }] = await ds.query("SELECT COUNT(*) AS n FROM report_dashboards WHERE space = ? AND scope = ? AND (? IS NULL OR user_id = ?)",
            [space, input.scope, owner, owner]);
        const max = owner === null ? config.REPORTS.MAX_COMPANY : config.REPORTS.MAX_PERSON;
        if (Number(n) >= max) throw ReportError.conflict(`There are already ${max} dashboards: delete one to add another`).with({ reason: "too_many_dashboards", max });
        const result = await ds.query(
            "INSERT INTO report_dashboards (space, scope, user_id, title, description, widgets, roles, shared_with_clients, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [space, input.scope, owner, input.title, input.description, JSON.stringify(widgets), input.roles === null ? null : JSON.stringify(input.roles),
             input.sharedWithClients === true ? 1 : 0, viewer.userId]);
        return this.one(viewer, String(result.insertId));
    }

    /** PUT /reports/dashboards/:id: the whole dashboard again. Its scope does not change (one of mine is copied for the company). */
    async update(viewer: RequestViewer, id: string, input: DashboardInput) {
        const row = await this.editable(viewer, id);
        if (row.scope !== input.scope) throw ReportError.invalid("The scope of a dashboard does not change: make a copy", "scope", "invalid");
        const person = await reportService().personOf(viewer);
        await this.checkInput(viewer, input, person.language);
        const widgets = this.widgetsOf(input.widgets, await datasetsFor(person), jsonOf<Widget[]>(row.widgets) ?? []);
        const shared = input.sharedWithClients ?? Boolean(Number(row.shared_with_clients));
        const ds = await Database.getInstance();
        await ds.query(
            "UPDATE report_dashboards SET title = ?, description = ?, widgets = ?, roles = ?, shared_with_clients = ?, updated_by = ?, updated_date = CURRENT_TIMESTAMP WHERE id = ?",
            [input.title, input.description, JSON.stringify(widgets), input.roles === null ? null : JSON.stringify(input.roles), shared ? 1 : 0, viewer.userId, row.id]);
        return this.one(viewer, id);
    }

    /** DELETE /reports/dashboards/:id. */
    async remove(viewer: RequestViewer, id: string): Promise<{ id: string; scope: string; title: string }> {
        const row = await this.editable(viewer, id);
        const ds = await Database.getInstance();
        await ds.query("DELETE FROM report_dashboards WHERE id = ?", [row.id]);
        return { id, scope: row.scope, title: row.title };
    }
}

/** Whether [asked] is the query [kept], as it was read (the keys may come in another order). */
function sameQuery(kept: ReportQuery, asked: unknown): boolean {
    const text = (value: unknown): string => JSON.stringify(value, (_key, inner) =>
        (inner !== null && typeof inner === "object" && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b))) : inner));
    return text(kept) === text(asked);
}

let instance: DashboardService | null = null;

export function dashboardService(): DashboardService {
    instance ??= new DashboardService();
    return instance;
}
