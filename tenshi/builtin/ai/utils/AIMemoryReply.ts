import { config } from "@TenshiJS/index";
import type { ToolCard } from "@TenshiJS/modules/defineModule";
import { translate } from "@TenshiJS/i18n/Texts";
import type { MemoryTurn } from "@TenshiJS/builtin/ai/services/AIMemoryService";
import type { MemoryOrder } from "@TenshiJS/builtin/ai/utils/AIMemoryOrder";

/*
    Phase 4 (spec 130, d17): what the chat says by itself about the memory, without a model.

      memoryReply  the answer to a message that only asks to remember ("Done, I will remember it: …"), in the language of the message;
      memoryCard   what the screen needs to draw under an answer, also after a reload: what was kept (to undo it) or why it was not.
*/

/** The kind of the card (the web draws it: "Undo", or "Turn the memory on and remember it"). */
export const MEMORY_CARD = "memory";

/** What the card of the memory keeps. */
export interface MemoryCardData {
    /** The memory that was kept, or null */
    id: number | null;
    /** What the person asked to keep: null when it is private data (it is never written twice) */
    text: string | null;
    /** It was already there: there is nothing to undo */
    known: boolean;
    refused: string | null;
    /** The answer is of the memory, not of a model: it has no other answer, no cost and nothing to vote */
    only: boolean;
}

/** The answer to a message that only asks to remember: kept, already known, or why not ([turn] null: the memory does not exist here). */
export function memoryReply(order: MemoryOrder, turn: MemoryTurn | null): string {
    const memory = config.AI.MEMORY;
    if (turn === null) return translate(order.language, "ai", "memory.unavailable");
    if (turn.refused !== null) {
        return translate(order.language, "ai", `memory.refused.${turn.refused}`, { max: turn.refused === "full" ? memory.MAX_ITEMS : memory.MAX_CHARS_PER_ITEM });
    }
    // "…at 8 a. m." already has its period
    return translate(order.language, "ai", turn.known ? "memory.known" : "memory.saved", { fact: order.fact }).replace(/\.[.\u3002]$/, ".");
}

/** The card of an answer about the memory ([only]: the answer has nothing else). */
export function memoryCard(turn: MemoryTurn | null, only: boolean): ToolCard {
    const kept = turn?.saved[0] ?? null;
    const refused = turn?.refused ?? null;
    const data: MemoryCardData = {
        id: kept?.id ?? null, text: refused === "sensitive" ? null : kept?.text ?? turn?.asked ?? null, known: turn?.known ?? false, refused, only,
    };
    return { kind: MEMORY_CARD, data: { ...data } };
}

/** The card of an answer of the model whose question also asked to remember something that was refused (else none). */
export function refusedCard(turn: MemoryTurn | null): ToolCard[] {
    return turn === null || turn.refused === null ? [] : [memoryCard(turn, false)];
}

/** Whether the stored [cards] of an answer say that the memory answered it, not a model. */
export function isMemoryReply(cards: string | null | undefined): boolean {
    try {
        const stored: unknown = JSON.parse(cards ?? "[]");
        return Array.isArray(stored) && stored.some(card => card?.kind === MEMORY_CARD && card.data?.only === true);
    } catch {
        return false;
    }
}
