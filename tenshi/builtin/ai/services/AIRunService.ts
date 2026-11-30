import { config } from "@TenshiJS/index";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { AIViewer } from "@TenshiJS/ai/memory/ConversationStore";
import { AgentRunService } from "@TenshiJS/ai/agents/AgentRunService";
import { RunStartInput } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { runRowToResponse, runToResponse, stepToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";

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

export class AIRunService {
    /** @param service the runs of tenshi (created on first use by default: the database is connected by then) */
    constructor(private service: AgentRunService | null = null) {}

    private runs(): AgentRunService {
        if (this.service === null) this.service = new AgentRunService();
        return this.service;
    }

    async start(viewer: AIViewer, input: RunStartInput, context: EventContext) {
        return runToResponse(await this.runs().start(viewer, input.agent, input.input, input.conversationId, context));
    }

    async find(viewer: AIViewer, id: string) {
        return runToResponse(await this.runs().find(viewer, id));
    }

    async page(viewer: AIViewer, page: number, size: number, status: string | null) {
        const { rows, total } = await this.runs().list(viewer, page, size, status);
        return { data: rows.map(runRowToResponse), pagination: { total, page, size, total_pages: Math.ceil(total / size) } };
    }

    async continue(viewer: AIViewer, id: string, body: { approve?: boolean; answer?: string }, context: EventContext) {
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
            if (stored.run.status === "failed") return sink.send("error", { message: stored.run.error_message, run });
            if (Date.now() >= deadline) return;
            if (Date.now() - quietSince >= keepAliveMs) {
                sink.comment("keep-alive");
                quietSince = Date.now();
            }
            await new Promise(resolve => setTimeout(resolve, config.AI.AGENTS.EVENTS_POLL_MS));
        }
    }
}
