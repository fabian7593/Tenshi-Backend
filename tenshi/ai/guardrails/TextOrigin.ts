import type { AIMessage } from "tenshi/ai/AITypes";
import type { AITool, AIToolContext } from "tenshi/ai/tools/ToolLoop";
import { activeGuardrails } from "tenshi/ai/guardrails/Guardrails";
import { hasFencedData } from "tenshi/ai/guardrails/UntrustedContent";
import ConfigManager from "tenshi/config/ConfigManager";

/*
    3.2.6: where the text a model read came from, and what may happen after it (OWASP LLM01 and LLM03).

    detectInjection() reads the words of an attack, so it only knows the ones somebody wrote down, in the languages somebody
    wrote them. An attack in another language, with other words or inside a picture of words goes past it. These rules do not
    read the words: they look at WHO wrote the text, so they work the same in every language.

      others    somebody else wrote it: what a tool answered, a document, another agent that read one. From then on an approval
                hook of the app is not asked: a tool with side effects waits for a person, whatever the text says about
                permissions. Only a tool declared trusted (nobody but the code writes what it answers) does not count.
      outside   it came from another service (the web, an external MCP server): the person who approves is told.
      app       data of the app: a tool that read rows or files of the company.

    And the "rule of two" for what leaves the app: a loop that read text from outside AND data of the app does not send
    anything to another service by itself (AITool.sends), not even with a tool an administrator set without approval.
*/

/** What a loop read so far (JSON: it is part of the checkpoint of a run). */
export interface TextRead {
    others?: boolean;
    outside?: boolean;
    app?: boolean;
}

/** What a person who approves is told about what the model read before it asked. */
export type ApprovalWarning = "suspicious" | "outside";

/** [a] and [b] together (an agent also carries what the agents before it read). */
export function mergeRead(a: TextRead | undefined, b: TextRead | undefined): TextRead {
    return {
        ...(a?.others || b?.others ? { others: true } : {}),
        ...(a?.outside || b?.outside ? { outside: true } : {}),
        ...(a?.app || b?.app ? { app: true } : {}),
    };
}

/** What the messages of a request already carry: fenced documents, and the answers of tools that are not [trusted]. */
export function readOfMessages(messages: AIMessage[], trusted: ReadonlySet<string>): TextRead {
    const byOthers = (message: AIMessage) => (message.role === "tool" ? !trusted.has(message.toolName ?? "") : hasFencedData(message.content));
    return messages.some(byOthers) ? { others: true } : {};
}

/** What the model reads with an answer of [tool]. */
export function readOfTool(tool: Pick<AITool, "trusted" | "outside">): TextRead {
    if (tool.outside) return { others: true, outside: true };
    return tool.trusted ? {} : { others: true, app: true };
}

/** Whether the approval hook of the app may decide after [read] (AI.GUARDRAILS.UNTRUSTED_CONTENT.AUTO_APPROVAL lets it). */
export function hookMayDecide(read: TextRead | undefined, context: AIToolContext): boolean {
    if (!read?.others) return true;
    const settings = ConfigManager.getInstance().getConfig().AI.GUARDRAILS;
    return settings.UNTRUSTED_CONTENT.AUTO_APPROVAL || !activeGuardrails(context).some(guard => guard.name === "untrusted_content");
}

/** Whether a call of [tool] would take data of the app out after the model read text from outside: a person decides it. */
export function takesDataOut(tool: Pick<AITool, "sends">, read: TextRead | undefined, context: AIToolContext): boolean {
    if (!tool.sends || !read?.outside || !read.app) return false;
    const settings = ConfigManager.getInstance().getConfig().AI.GUARDRAILS;
    return settings.TOOL_POLICY.ASK_BEFORE_SENDING && activeGuardrails(context).some(guard => guard.name === "tool_policy");
}

/** What to tell the person who approves a call of a loop (null: nothing special). */
export function approvalWarning(state: { tainted?: boolean; read?: TextRead } | null | undefined): ApprovalWarning | null {
    if (state?.tainted) return "suspicious";
    return state?.read?.outside ? "outside" : null;
}
