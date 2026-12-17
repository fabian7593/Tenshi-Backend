import type { ToolCard } from "tenshi/modules/defineModule";
import { catalogTools } from "tenshi/mcp/server/McpCatalog";
import { toolPersonOf } from "tenshi/mcp/server/ToolPerson";
import { currentOrganizationId } from "tenshi/tenancy/TenantContext";

/** The most cards under one answer. */
const MAX_CARDS = 4;

/*
    3.1.25: what the chat draws under an answer (a chart, for example), from the calls its model made: each tool says its
    own with `card` of its declaration. The message keeps them, so a card says what to ask again (the query of a report),
    never what it answered: opened another day, it shows what that person may see then.
*/
export async function callCardsOf(calls: Array<{ name: string; arguments: unknown }>, userId: string): Promise<ToolCard[]> {
    const tools = new Map(catalogTools().filter(tool => tool.card !== undefined).map(tool => [tool.name, tool]));
    const wanted = calls.filter(call => tools.has(call.name));
    if (wanted.length === 0) return [];
    const person = await toolPersonOf(userId, currentOrganizationId());
    const cards = new Map<string, ToolCard>();
    for (const call of wanted) {
        try {
            const args = call.arguments !== null && typeof call.arguments === "object" && !Array.isArray(call.arguments) ? call.arguments as Record<string, unknown> : {};
            const card = await tools.get(call.name)?.card?.(args, person) ?? null;
            // The same question asked twice is one card
            if (card !== null) cards.set(JSON.stringify(card), card);
        } catch (error) {
            // The answer in words is already there: a card that cannot be read never breaks it
            console.warn(`AI: the card of the tool "${call.name}" could not be read: ${String((error as Error)?.message ?? error)}`);
        }
    }
    return [...cards.values()].slice(-MAX_CARDS);
}
