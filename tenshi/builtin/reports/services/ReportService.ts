import { config } from "@TenshiJS/index";
import { getAIClient } from "@TenshiJS/ai/AI";
import { windowCharsOf } from "@TenshiJS/ai/AIConfig";
import { isAIPieceUsable, switchOf } from "@TenshiJS/ai/AIFeatures";
import { aiTierService } from "@TenshiJS/ai/AITiers";
import { prompts } from "@TenshiJS/ai/prompts/PromptRegistry";
import { usageToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";
import { DraftInput, PeriodInput, ResultsInput } from "@TenshiJS/builtin/reports/dtos/ReportDTO";
import { ReportError, ReportProblem, problemOf } from "@TenshiJS/builtin/reports/utils/ReportErrors";
import { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";
import { LANGUAGE_NAMES } from "@TenshiJS/i18n/Languages";
import { languageOfUser } from "@TenshiJS/i18n/PersonLanguage";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { ReportPerson } from "@TenshiJS/reports/DatasetDefinition";
import { DatasetView, datasetsFor } from "@TenshiJS/reports/Datasets";
import { reportRunOptions, reportZone } from "@TenshiJS/reports/ReportSettings";
import { bucketOf } from "@TenshiJS/reports/ReportPeriods";
import { draftMessage, draftSchema, periodsNamed, readWrittenQuery, withDaysAsked } from "@TenshiJS/reports/ReportDraft";
import { ReportQuery, ReportQueryError, describeDatasets, readReportQuery } from "@TenshiJS/reports/ReportQuery";
import { ReportResult, runReportQuery } from "@TenshiJS/reports/ReportRunner";
import { companyOfRequest } from "@TenshiJS/builtin/organization/utils/CompanyItems";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";

/*
    3.1.25, the reports (d35 to d39): what a person may ask, the answer of a query, and a question in words that the AI turns
    into a query. The AI gets the names of the catalog this person has, never a row nor a sensitive field, and what it
    writes is checked as if a person had written it.
*/

export const REPORT_PROMPT = "ai.report.query";
/** How many times the AI writes a query: after the first one, with what was wrong. */
const DRAFT_ATTEMPTS = 3;
/** How many charts of a dashboard are asked at once, so one person never takes every connection. */
const AT_ONCE = 3;

/** One chart of a dashboard: its answer, or why it has none. */
export type WidgetResult = { id: string; result: ReportResult; problem: null } | { id: string; result: null; problem: ReportProblem };

/** [query] over the period of the whole dashboard, when it has one. */
export function withPeriod(query: unknown, period: PeriodInput | null): unknown {
    return period === null || query === null || typeof query !== "object" ? query : { ...query, ...period };
}

/** Runs [work] over [items], [AT_ONCE] at a time, and answers in their order. */
async function inTurns<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
        for (let index = next++; index < items.length; index = next++) results[index] = await work(items[index]);
    }));
    return results;
}

/** Whether the AI writes queries for [userId]: the module ai, its piece and their plan. */
export async function aiMayAsk(userId: string): Promise<boolean> {
    return isModuleActive("ai") && isAIPieceUsable("reports", userId);
}

/** Whether a tool may ask the data for [userId]: the same switch; without the module ai (an external assistant by MCP) only its switch. */
export async function toolMayAsk(userId: string): Promise<boolean> {
    return isModuleActive("ai") ? isAIPieceUsable("reports", userId) : switchOf(config.AI.FEATURES, "reports");
}

export class ReportService {
    async personOf(viewer: Pick<RequestViewer, "userId" | "role" | "isAdmin">): Promise<ReportPerson> {
        return { userId: viewer.userId, role: viewer.role, isAdmin: viewer.isAdmin, organizationId: companyOfRequest(), language: await languageOfUser(viewer.userId) };
    }

    /** GET /reports/catalog: what [viewer] may ask, in their language, and whether the AI helps. */
    async catalog(viewer: RequestViewer) {
        const datasets = await datasetsFor(await this.personOf(viewer));
        return {
            datasets: datasets.map(dataset => ({
                name: dataset.name, label: dataset.label, description: dataset.description, reach: dataset.reach, date: dataset.date,
                fields: dataset.fields.map(({ name, label, type, choices, sensitive }) => ({ name, label, type, choices, sensitive })),
            })),
            ai: datasets.length > 0 && await aiMayAsk(viewer.userId),
            time_zone: reportZone(),
            limits: { rows: config.REPORTS.MAX_ROWS, export_rows: config.REPORTS.MAX_EXPORT_ROWS, widgets: config.REPORTS.MAX_WIDGETS },
        };
    }

    /** The answer of one query. [forModel]: written by a model, which never reaches a sensitive field. [rows]: the top of a file. */
    async run(person: ReportPerson, raw: unknown, how: { forModel?: boolean; rows?: number; datasets?: DatasetView[] } = {}): Promise<ReportResult> {
        const datasets = how.datasets ?? await datasetsFor(person, how.forModel === true);
        const options = reportRunOptions(how.rows);
        const query = (how.forModel === true ? readWrittenQuery : readReportQuery)(raw, datasets, options.maxRows);
        return runReportQuery(query, datasets.find(dataset => dataset.name === query.dataset) as DatasetView, person, options);
    }

    /** POST /reports/results: the charts of a dashboard, each one with its answer or why it has none. */
    async results(viewer: RequestViewer, input: ResultsInput): Promise<WidgetResult[]> {
        const person = await this.personOf(viewer);
        const datasets = await datasetsFor(person);
        return inTurns(input.items, async ({ id, query }): Promise<WidgetResult> => {
            try {
                return { id, result: await this.run(person, withPeriod(query, input.period), { datasets }), problem: null };
            } catch (error) {
                const problem = problemOf(error);
                // One chart that fails never takes the others with it; a fault of ours goes to the log
                if (problem === "failed") await insertLogBackend("results", "ReportService", String((error as Error)?.message ?? error), 500, "ERROR", viewer.userId, null);
                return { id, result: null, problem };
            }
        });
    }

    /** POST /reports/draft: the question in words as a query of the catalog, already run (result null: the data does not have it). */
    async draft(viewer: RequestViewer, input: DraftInput) {
        if (!(await aiMayAsk(viewer.userId))) throw ReportError.forbidden("The AI does not write reports here").with({ reason: "not_in_plan", feature: "reports" });
        const person = await this.personOf(viewer);
        const datasets = await datasetsFor(person, true);
        if (datasets.length === 0) throw ReportError.forbidden("There is no data this person may ask about").with({ reason: "no_data" });
        // The query on the screen, when it is still one of the catalog of the model (a person may have added a sensitive field)
        const current = this.currentFor(input.current, datasets);
        const prompt = await prompts.get(REPORT_PROMPT).render({
            app: config.COMPANY?.NAME || "the application",
            datasets: describeDatasets(datasets),
            today: bucketOf(new Date(), "day", reportZone()),
            language: LANGUAGE_NAMES[person.language],
        }, { userId: viewer.userId, role: viewer.role ?? null });
        const tiers = aiTierService();
        const profile = await tiers.profileFor(input.tier, await tiers.accessOfUser(viewer.userId));
        const client = getAIClient(profile);
        // The period on the screen may be one with a number too: the model writes it again when the question does not change it
        const schema = draftSchema(datasets, [...periodsNamed(input.question), ...(current === null ? [] : [current.period])]);
        const request = prompt.toRequest(draftMessage(input.question, current, datasets, LANGUAGE_NAMES[person.language]));
        let problem = "";
        for (let attempt = 1; attempt <= DRAFT_ATTEMPTS; attempt++) {
            const answer = await client.structured<Record<string, unknown>>(
                problem === "" ? request : { ...request, messages: [...request.messages, { role: "user", content: `That query had a problem: ${problem}\nWrite it again.` }] },
                schema, { ...prompt.context({ purpose: "report:query", userId: viewer.userId }), tier: input.tier, maxInputChars: windowCharsOf(config.AI, profile) }, { schemaName: "report_query" });
            const usage = { usage: usageToResponse(answer.usage), model: answer.result.model };
            if (answer.value.answerable !== true) return { result: null, reason: "not_in_data", ...usage };
            try {
                return { result: await this.run(person, withDaysAsked(answer.value, input.question), { datasets, forModel: true }), reason: null, ...usage };
            } catch (error) {
                if (!(error instanceof ReportQueryError)) throw error;
                problem = error.message;
            }
        }
        return { result: null, reason: "not_understood", usage: null, model: null };
    }

    private currentFor(raw: unknown | null, datasets: DatasetView[]): ReportQuery | null {
        if (raw === null) return null;
        try {
            return readReportQuery(raw, datasets, config.REPORTS.MAX_ROWS);
        } catch (error) {
            if (error instanceof ReportQueryError) return null;
            throw error;
        }
    }
}

let instance: ReportService | null = null;

export function reportService(): ReportService {
    instance ??= new ReportService();
    return instance;
}
