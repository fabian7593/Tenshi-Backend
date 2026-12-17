import { AIChatRequest, AIChatResult, AIToolCall } from "tenshi/ai/AITypes";
import { JsonSchema, validateJsonSchema } from "tenshi/ai/json/JsonSchema";
import { extractJson } from "tenshi/ai/json/extractJson";
import { structuredInstructions } from "tenshi/ai/json/StructuredOutput";
import { withoutNulls } from "tenshi/ai/tools/AnswerChecks";
import type { AITool } from "tenshi/ai/tools/ToolLoop";

/*
    3.1.27: a person asked for an action with a change ("another email") and the model answered with a text ("I invite her") instead
    of calling the tool again (small models do it). Asking once more in the same words often ends the same way, so it is asked for
    the values only: one short request whose answer must follow the schema of the tool. What comes out is a call that waits for the
    person, as the first one did. Nothing runs here.
*/

/** The longest text of the person or of the values that goes in the request. */
const MAX_PART = 2000;

const part = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, MAX_PART);

/** The answer asked for: the values after the change, and whether the change fits in them. */
function schemaOf(tool: AITool): JsonSchema {
    return {
        type: "object", additionalProperties: false, required: ["possible", "arguments"],
        properties: {
            possible: { type: "boolean", description: "false when the change cannot be made with these values" },
            arguments: tool.definition.parameters,
        },
    };
}

/** The request of the values of [call] after [change]. */
export function changeRequest(call: AIToolCall, tool: AITool, change: string, asked: string): AIChatRequest {
    const schema = schemaOf(tool);
    return {
        system: "An action of an application waits for the approval of a person, who wants one change in its values. Write all its values after that "
            + `change: the ones they did not mention stay exactly as they were. You do not do the action.\n${structuredInstructions(schema)}`,
        messages: [{
            role: "user",
            content: `The action: ${call.name} (${part(tool.definition.description)})\nIts values now: ${JSON.stringify(call.arguments ?? {}).slice(0, MAX_PART)}\n`
                + `What the person had asked: ${part(asked)}\nThe change they want: ${part(change)}`,
        }],
        responseFormat: { type: "json", schema, name: "changed_values" },
    };
}

/** [call] with the values of the answer [said], or null when there is no change to propose. */
export function changedCall(call: AIToolCall, tool: AITool, said: AIChatResult): AIToolCall | null {
    let read: { possible?: unknown; arguments?: unknown } | null;
    try {
        read = extractJson(said.text) as typeof read;
    } catch {
        return null;
    }
    if (read?.possible !== true || read.arguments === null || typeof read.arguments !== "object") return null;
    const values = withoutNulls(read.arguments, tool.definition.parameters);
    const same = JSON.stringify(values) === JSON.stringify(call.arguments ?? {});
    return same || validateJsonSchema(values, tool.definition.parameters).length > 0 ? null : { id: `${call.id}_changed`.slice(-60), name: call.name, arguments: values };
}
