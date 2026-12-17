import { config } from "@TenshiJS/index";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { AIViewer } from "@TenshiJS/ai/memory/ConversationStore";
import { AgentRunError, AgentRunService, ContinueInput } from "@TenshiJS/ai/agents/AgentRunService";
import { RunStartInput } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { failMessage } from "@TenshiJS/ai/agents/RunMessages";
import { runRowToResponse, runToResponse, stepToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";
import { RunRepository } from "@TenshiJS/ai/agents/RunRepository";
import { agentRunDefinition, cataloguedAgentRuns } from "@TenshiJS/ai/agents/AgentRuns";
import { aiRulesService } from "@TenshiJS/builtin/ai/services/AIRulesService";
import { agentModelService } from "@TenshiJS/ai/agents/exam/AgentModels";
import { runKnowledgeText } from "@TenshiJS/ai/agents/RunKnowledge";
import { aiKnowledgeService } from "@TenshiJS/builtin/ai/services/AIKnowledgeService";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { getMessage } from "@TenshiJS/utils/jsonUtils";
import { languageOfUser } from "@TenshiJS/i18n/PersonLanguage";
import { Language } from "@TenshiJS/i18n/Languages";
import { hasText, translate } from "@TenshiJS/i18n/Texts";
import { permissionCheckOf } from "@TenshiJS/rbac/UserIdentity";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";

/*
    The runs of agents of the AI module: what the routes of /ai/runs answer. The work is
    in tenshi/ai/agents (AgentRunService: the states, the jobs, the conversation, the audit); this
    service only turns it into the answers of the API and follows a run for its events (SSE).
*/

/** Where the events of a run are written (the Server-Sent Events of GET /ai/runs/:id/events). */
export interface RunEventSink {
    send(event: "step" | "pause" | "done" | "error", data: unknown, id?: string): void;
    /** A comment line (keeps proxies from closing a quiet stream) */
    comment(text: string): void;
    /** true once the client went away */
    closed(): boolean;
}

/** A comment is sent when nothing else was for this long. */
const KEEP_ALIVE_MS = 15_000;

/** 3.1.23: whether the model of the agents may work in the app, and why not. */
async function appModelState(): Promise<{ reason: "model_not_fit" | "model_examining" | null }> {
    const model = await agentModelService().ofProfile();
    return { reason: model.allowed ? null : model.state === "examining" ? "model_examining" : "model_not_fit" };
}

export class AIRunService {
    /** @param service the runs of tenshi (created on first use by default: the database is connected by then) */
    constructor(private service: AgentRunService | null = null, private readonly repository: Pick<RunRepository, "sameOpen"> = new RunRepository()) {}

    private runs(): AgentRunService {
        if (this.service === null) this.service = new AgentRunService();
        return this.service;
    }

    async start(viewer: AIViewer, input: RunStartInput, context: EventContext) {
        // 3.1.23: an agent that works in the app needs a model that passed its exam
        const entry = agentRunDefinition(input.agent)?.catalog;
        const why = entry?.usesApp ? (await appModelState()).reason : null;
        if (why !== null) throw new AgentRunError("model_not_fit", getMessage(ConstMessagesJson.AI_MODEL_NOT_FIT), { reason: why });
        // 3.1.27: what it may look in, as in the chat: the choice of the person within what the company allows
        const knowledge = runKnowledgeText(await aiKnowledgeService().resolveRun(viewer, input.use, entry?.knowledge ?? [], Boolean(entry?.usesApp)));
        await this.checkRules(viewer, input, knowledge);
        return runToResponse(await this.runs().start(viewer, input.agent, input.input, input.conversationId, context, input.maxCredits, knowledge));
    }

    /** 3.1.22: POST /ai/runs/:id/retry: a failed run goes on from its last checkpoint. */
    async retry(viewer: AIViewer, id: string, context: EventContext) {
        return runToResponse(await this.runs().retry(viewer, id, context));
    }

    /**
     * 3.1.22: GET /ai/agents: the agents of the catalog [viewer] may start, in [language] (the texts of the area "ai",
     * agents.<name>.*, else the English of the definition), with the cap a run gets when it says none and the highest one.
     */
    async catalog(viewer: AIViewer, language: Language) {
        const can = permissionCheckOf(viewer.userId, currentOrganizationId());
        const text = (key: string, fallback: string) => (hasText("ai", key) ? translate(language, "ai", key) : fallback);
        const agents = [];
        const { reason } = await appModelState();
        for (const definition of cataloguedAgentRuns()) {
            const entry = definition.catalog!;
            if (entry.permission && !(await can(entry.permission))) continue;
            const key = `agents.${definition.name}`;
            agents.push({
                name: definition.name,
                title: text(`${key}.title`, entry.title),
                description: text(`${key}.description`, entry.description),
                fields: entry.fields.map(field => ({
                    name: field.name, kind: field.kind, required: Boolean(field.required),
                    label: text(`${key}.fields.${field.name}`, field.name),
                    placeholder: hasText("ai", `${key}.fields.${field.name}.placeholder`) ? translate(language, "ai", `${key}.fields.${field.name}.placeholder`) : null,
                    max: field.max ?? (field.kind === "number" ? null : 2000), min: field.kind === "number" ? field.min ?? 0 : null,
                    choices: field.kind === "choice" ? field.choices ?? [] : null,
                })),
                estimate_credits: entry.estimateCredits,
                uses_app: Boolean(entry.usesApp),
                asks_approval: Boolean(entry.asksApproval ?? entry.usesApp),
                // 3.1.27: what the person may let it look in (GET /ai/knowledge says which ones the company leaves to choose)
                knowledge: [...(entry.knowledge ?? [])],
                // 3.1.23: why it cannot start now: its model did not pass the exam, or is taking it (null: it can)
                unavailable_reason: entry.usesApp ? reason : null,
            });
        }
        const settings = config.AI.AGENTS;
        return { agents, max_credits: { default: settings.DEFAULT_MAX_CREDITS > 0 ? settings.DEFAULT_MAX_CREDITS : null, max: settings.MAX_CREDITS } };
    }

    /**
     * 3.1.22: the input of a run passes the rules of the company before it is queued (d27). 3.1.25: here only what the code sees
     * (the blocked words, the competitors, an obvious topic from outside): 422 out_of_bounds with the message of the company in
     * data.message, recorded in the questions stopped, and nothing is queued. The check of a model is the first thing the worker
     * does (RunRules.checkInput): a person never waits for it. An input the agent cannot read is left to the start (its 400).
     */
    private async checkRules(viewer: AIViewer, input: RunStartInput, knowledge: string | null): Promise<void> {
        const definition = agentRunDefinition(input.agent);
        if (definition === null) return;
        let parsed: unknown;
        try {
            parsed = definition.readInput(input.input ?? {});
        } catch {
            return;
        }
        // 3.1.27: the same work asked twice (a person who left and came back) is done and paid once
        const same = await this.repository.sameOpen(viewer.userId, input.agent, JSON.stringify(parsed ?? null), knowledge);
        if (same !== null && !input.again) {
            throw new AgentRunError("same_run", "The same work is being done now: follow that run, or send again: true", { reason: "same_run", run_id: same });
        }
        const rules = aiRulesService();
        const effective = await rules.effective();
        const stop = await rules.checkWords(effective, definition.describeInput ? definition.describeInput(parsed) : JSON.stringify(parsed));
        if (stop === null) return;
        await rules.record(viewer, stop);
        // The message of the company goes in data.message: a client shows data, never the info of an error
        const message = await rules.messageOf(effective, await languageOfUser(viewer.userId));
        throw new AgentRunError("out_of_bounds", message, { reason: "out_of_bounds", message, stopped: { rule: stop.rule, stage: stop.stage }, rules_credits: 0 });
    }

    async find(viewer: AIViewer, id: string) {
        return runToResponse(await this.runs().find(viewer, id));
    }

    async page(viewer: AIViewer, page: number, size: number, status: string | null) {
        const { rows, total } = await this.runs().list(viewer, page, size, status);
        return { data: rows.map(runRowToResponse), pagination: { total, page, size, total_pages: Math.ceil(total / size) } };
    }

    async continue(viewer: AIViewer, id: string, body: ContinueInput, context: EventContext) {
        return runToResponse(await this.runs().continue(viewer, id, body, context));
    }

    async close(viewer: AIViewer, id: string, context: EventContext) {
        return runToResponse(await this.runs().close(viewer, id, context));
    }

    async cancel(viewer: AIViewer, id: string, context: EventContext) {
        return runToResponse(await this.runs().cancel(viewer, id, context));
    }

    /**
     * Follows the run [id]: a "step" event for each step after [after] that appears or changes, then
     * one "pause", "done" or "error" event when it stops, and the stream ends. The run is read every
     * AI.AGENTS.EVENTS_POLL_MS (its worker may be another process of the cluster); after
     * AI.AGENTS.EVENTS_MAX_SECONDS the stream ends and the client opens it again (with ?after=).
     */
    async follow(viewer: AIViewer, id: string, after: number, sink: RunEventSink, keepAliveMs: number = KEEP_ALIVE_MS): Promise<void> {
        const deadline = Date.now() + config.AI.AGENTS.EVENTS_MAX_SECONDS * 1000;
        const sent = new Map<number, string>();
        let quietSince = Date.now();
        while (!sink.closed()) {
            let stored;
            try {
                stored = await this.runs().find(viewer, id);
            } catch (error: any) {
                sink.send("error", { message: String(error?.message ?? error) });
                return;
            }
            for (const step of stored.steps) {
                const signature = `${step.status}|${step.summary}`;
                if (step.index <= after || sent.get(step.index) === signature) continue;
                sent.set(step.index, signature);
                sink.send("step", stepToResponse(step), String(step.index));
                quietSince = Date.now();
            }
            const run = runRowToResponse(stored.run);
            if (stored.run.status === "paused") return sink.send("pause", run);
            if (stored.run.status === "completed") return sink.send("done", run);
            if (stored.run.status === "failed") return sink.send("error", { message: failMessage(stored.run.error_code), run });
            if (Date.now() >= deadline) return;
            if (Date.now() - quietSince >= keepAliveMs) {
                sink.comment("keep-alive");
                quietSince = Date.now();
            }
            await new Promise(resolve => setTimeout(resolve, config.AI.AGENTS.EVENTS_POLL_MS));
        }
    }
}
