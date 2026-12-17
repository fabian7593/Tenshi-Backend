import { activeEmbedder, isEmbeddingsActive } from "tenshi/embeddings/EmbedderFactory";
import { debuggingMessage } from "tenshi/utils/logsUtils";

/*
    3.1.23: the tools that fit a request best. Each tool is text the model reads in every call, and with too many a model
    chooses worse; so above AI.AGENTS.MAX_TOOLS, or above the room they have in the window of the model (the chat), it
    gets only the closest ones (the industry calls it tool search). By
    meaning while the module embeddings runs on this server (a request in any language finds a tool described in
    English), else by the words they share.
*/

interface Described {
    name: string;
    description: string;
}

/** The vectors of the tools, by model and text (a tool does not change while the server runs). */
const vectors = new Map<string, number[]>();

/** The words of a text of 3 letters or more, without accents nor case. */
export function wordsOf(text: string): Set<string> {
    return new Set(text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 3));
}

function textOf(tool: Described): string {
    return `${tool.name.replace(/_/g, " ")}: ${tool.description}`;
}

async function scoresByMeaning(tools: Described[], request: string): Promise<number[] | null> {
    if (!isEmbeddingsActive()) return null;
    const embedder = activeEmbedder();
    // A model outside this server would cost credits in every question: the words are enough then
    if (embedder.sendsTextOutside) return null;
    try {
        const keyOf = (tool: Described) => `${embedder.modelKey}|${textOf(tool)}`;
        const missing = tools.filter(tool => !vectors.has(keyOf(tool)));
        const embedded = await embedder.embed([request.slice(0, 2000), ...missing.map(textOf)], "query", { purpose: "agent:tools", userId: null });
        missing.forEach((tool, index) => vectors.set(keyOf(tool), embedded[index + 1]));
        const asked = embedded[0];
        return tools.map(tool => vectors.get(keyOf(tool))!.reduce((sum, value, index) => sum + value * asked[index], 0));
    } catch (error) {
        debuggingMessage(`The tools were chosen by words: ${String((error as Error)?.message ?? error)}`);
        return null;
    }
}

/** The room the tools have in the window of the model: the most tokens, and what each tool takes. */
export interface ToolRoom<T> {
    tokens: number;
    of: (tool: T) => number;
}

/** At most [max] of [tools], and no more than the ones [room] holds: the ones closest to [request], in the order they came. */
export async function fittingTools<T extends Described>(tools: T[], request: string, max: number, room: ToolRoom<T> | null = null): Promise<T[]> {
    const costs = tools.map(tool => (room === null ? 0 : room.of(tool)));
    let left = room === null ? 0 : room.tokens;
    if (tools.length <= max && costs.reduce((sum, cost) => sum + cost, 0) <= left) return tools;
    const asked = wordsOf(request);
    const scores = await scoresByMeaning(tools, request)
        ?? tools.map(tool => [...wordsOf(textOf(tool))].filter(word => asked.has(word)).length);
    const chosen = new Set<number>();
    for (const index of tools.map((_, position) => position).sort((a, b) => scores[b] - scores[a] || a - b)) {
        if (chosen.size >= max) break;
        if (costs[index] > left) continue;
        left -= costs[index];
        chosen.add(index);
    }
    return tools.filter((_, index) => chosen.has(index));
}
