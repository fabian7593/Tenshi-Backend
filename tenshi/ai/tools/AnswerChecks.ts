import { JsonSchema } from "tenshi/ai/json/JsonSchema";

/*
    3.1.26: what keeps a small model from making data up when it works with tools (ToolLoop.ts). Measured with qwen2.5:7b: asked for
    the team, it called the right tool with its optional filters as null, the schema refused the call, and it answered with names
    that nobody has.

     - withoutNulls: an optional argument sent as null is an argument that was not sent;
     - nothingWasRead: every call failed and the model answers anyway: it has no data, so the answer goes back once;
     - hasBlanks: the tools answered and the model wrote "[name of the administrator]" instead of the name: it goes back once.
*/

/** [args] without the optional arguments that came as null, where [schema] does not accept a null. */
export function withoutNulls(args: unknown, schema: JsonSchema): any {
    if (args === null || typeof args !== "object" || Array.isArray(args) || schema.properties === undefined) return args;
    const accepts = (name: string): boolean => {
        const property = schema.properties?.[name] as JsonSchema | undefined;
        if (property === undefined || (schema.required ?? []).includes(name)) return true;
        const types = Array.isArray(property.type) ? property.type : [property.type];
        return property.type === undefined || types.includes("null") || (property.enum ?? []).includes(null as never);
    };
    return Object.fromEntries(Object.entries(args).filter(([name, value]) => value !== null || accepts(name)));
}

/** Whether tools were called and none of them ran: whatever the answer says of the application, nobody told it. */
export function nothingWasRead(calls: ReadonlyArray<{ status: string }>): boolean {
    return calls.length > 0 && calls.every(call => ["invalid_arguments", "unknown_tool", "failed"].includes(call.status));
}

/** A blank to fill in ("[nombre del cliente]", "[name]"), and not a citation ([1]), a link nor a box of a list ([x]). */
export function hasBlanks(answer: string): boolean {
    return /\[\p{L}[\p{L}\p{M}\s/'’-]{2,60}\](?!\()/u.test(answer);
}

export const NOTHING_WAS_READ = "(Note of the application, not of the person.) None of your calls worked, so you have no data of the application. "
    + "Call the tool again with the right arguments (leave out the optional ones), or say that you could not read it. "
    + "Never write names, figures or dates that no tool gave you. Do not mention this note.";

export const IT_HAS_BLANKS = "(Note of the application, not of the person.) Your answer has blanks between brackets. Write it again with the real data the "
    + "tools gave you; if they did not give it, say so. Do not mention this note.";
