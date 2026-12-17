import { ConstMessagesJson } from "tenshi/consts/Const";
import { getMessage } from "tenshi/utils/jsonUtils";
import { Language } from "tenshi/i18n/Languages";
import { translate } from "tenshi/i18n/Texts";
import { PauseReason, RUN_ERROR_CODES, RunErrorCode } from "tenshi/ai/agents/RunErrors";

/*
    The texts a user reads about a run: why it paused and what it asks. They are generic
    and come from messages.json (an application translates or rewrites them in its own
    src/data/json/messages.json), with the values of the pause in their {placeholders}.
*/

/** The message [key] with each {name} replaced by its value. */
export function fillMessage(key: string, values: Record<string, unknown> = {}): string {
    let text = getMessage(key);
    for (const [name, value] of Object.entries(values)) {
        text = text.split(`{${name}}`).join(String(value ?? ""));
    }
    return text;
}

/** Why the run failed, for the person in [language] (3.1.27): never what the job, the provider or a route said. */
export function failMessage(code: string | null | undefined, language: Language = "en"): string {
    const known: RunErrorCode = RUN_ERROR_CODES.find(one => one === code) ?? "unexpected";
    return translate(language, "ai", `runs.failed.${known}`);
}

/** The words of a limit for a person. */
function limitName(limit: unknown): string {
    if (limit === "rounds") return "review rounds";
    if (limit === "tool_steps") return "tool calls";
    return String(limit ?? "steps");
}

/** Why the run paused and what it asks, for the user (the message of the conversation and of GET /ai/runs/:id). */
export function pauseMessage(reason: PauseReason, detail: Record<string, unknown>): string {
    switch (reason) {
        case "budget":
            if (detail.credits === "none") return fillMessage(ConstMessagesJson.AI_RUN_PAUSED_NO_CREDITS);
            // 3.1.22: the cap of the run itself
            if (detail.credits === "run_cap") return fillMessage(ConstMessagesJson.AI_RUN_PAUSED_RUN_CAP, { cap: detail.cap });
            // 3.1.5: a monthly cap of the owner (of the whole account, or of the person)
            if (detail.credits === "cap") {
                return fillMessage(ConstMessagesJson.AI_RUN_PAUSED_CAP, {
                    cap: detail.cap === "wallet" ? "for the whole account" : "for you", resets_at: String(detail.resets_at ?? "").slice(0, 10),
                });
            }
            return fillMessage(ConstMessagesJson.AI_RUN_PAUSED_BUDGET, { percent: detail.percent });
        case "approval":
            return fillMessage(ConstMessagesJson.AI_RUN_PAUSED_APPROVAL, { tool: detail.tool });
        case "user":
            return fillMessage(ConstMessagesJson.AI_RUN_PAUSED_USER, { question: detail.question });
        case "stalled":
            return fillMessage(ConstMessagesJson.AI_RUN_PAUSED_STALLED, { minutes: detail.minutes });
        default:
            return fillMessage(ConstMessagesJson.AI_RUN_PAUSED_LIMIT, { limit: limitName(detail.limit) });
    }
}

/** What the user can do with a paused run: continue (approving or not, or answering) or close it. */
export function pauseActions(reason: PauseReason, detail: Record<string, unknown> = {}): Array<{ action: string; body: Record<string, unknown> | null }> {
    const close = { action: "close", body: null };
    // 3.1.22: the cap of the run goes on with a higher one
    if (reason === "budget" && detail.credits === "run_cap") return [{ action: "continue", body: { max_credits: "..." } }, close];
    if (reason === "approval") return [{ action: "continue", body: { approve: true } }, { action: "continue", body: { approve: false } }, close];
    if (reason === "user") return [{ action: "continue", body: { answer: "..." } }, close];
    return [{ action: "continue", body: null }, close];
}
