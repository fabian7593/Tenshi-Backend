import { withoutRepeatedSearch, withoutSearch } from "tenshi/ai/agents/AppTools";
import { AIChatRequest, AIChatResult, AIToolCall, emptyUsage } from "tenshi/ai/AITypes";
import { hasBlanks, IT_HAS_BLANKS, nothingWasRead, NOTHING_WAS_READ, withoutNulls } from "tenshi/ai/tools/AnswerChecks";
import { AITool, runToolLoop } from "tenshi/ai/tools/ToolLoop";

/** 3.1.26: what keeps a small model from making data up when it works with tools. */

const SCHEMA = {
    type: "object", required: ["id"], additionalProperties: false,
    properties: { id: { type: "string" }, q: { type: "string" }, role: { type: ["string", "null"] }, size: { type: "integer" } },
} as any;

describe("withoutNulls: an optional argument sent as null was not sent", () => {
    it("takes out the optional ones that do not accept a null, and nothing else", () => {
        expect(withoutNulls({ id: "7", q: null, role: null, size: null }, SCHEMA)).toEqual({ id: "7", role: null });
        // A required one stays: the schema says what is wrong with it
        expect(withoutNulls({ id: null, q: "ana" }, SCHEMA)).toEqual({ id: null, q: "ana" });
        expect(withoutNulls({ other: null }, SCHEMA)).toEqual({ other: null });
        expect(withoutNulls(null, SCHEMA)).toBeNull();
        expect(withoutNulls([null], SCHEMA)).toEqual([null]);
        expect(withoutNulls({ q: null }, {})).toEqual({ q: null });
    });
});

describe("hasBlanks: a blank instead of the data", () => {
    it.each(["El administrador es [nombre del administrador].", "Dear [customer name],", "O pedido é [número do pedido]", "担当者は[担当者の名前]です"])("%s", answer => {
        expect(hasBlanks(answer)).toBe(true);
    });
    it.each(["It closes at six [1].", "See [the price list](https://example.com/prices).", "- [x] Call Ana", "Lucia, Marco and Sofia.", "[]"])("not %s", answer => {
        expect(hasBlanks(answer)).toBe(false);
    });
});

describe("nothingWasRead and withoutRepeatedSearch", () => {
    it("only when every call failed; a refusal is an answer", () => {
        expect(nothingWasRead([])).toBe(false);
        expect(nothingWasRead([{ status: "invalid_arguments" }, { status: "failed" }])).toBe(true);
        expect(nothingWasRead([{ status: "invalid_arguments" }, { status: "ok" }])).toBe(false);
        expect(nothingWasRead([{ status: "refused" }])).toBe(false);
    });

    it("the text to look for goes when it repeats a filter", () => {
        expect(withoutRepeatedSearch({ q: "Admin", role_code: "admin" })).toEqual({ role_code: "admin" });
        expect(withoutRepeatedSearch({ q: "ana", role_code: "admin" })).toEqual({ q: "ana", role_code: "admin" });
        expect(withoutRepeatedSearch({ role_code: "admin" })).toEqual({ role_code: "admin" });
        // And when nothing matches both, the filter alone is asked
        expect(withoutSearch({ q: "administrador", role_code: "admin" })).toEqual({ role_code: "admin" });
        expect(withoutSearch({ q: "ana" })).toBeNull();
        expect(withoutSearch({ role_code: "admin" })).toBeNull();
        expect(withoutSearch({ q: "ana", role_code: "" })).toBeNull();
    });
});

describe("the loop of the tools", () => {
    const team: AITool = {
        definition: { name: "team", description: "The team", parameters: { type: "object", properties: { q: { type: "string" } }, additionalProperties: false } as any },
        execute: async () => [{ name: "Lucia" }],
    } as AITool;
    const turn = (text: string, toolCalls: AIToolCall[] = []): AIChatResult =>
        ({ text, toolCalls, usage: emptyUsage(), finishReason: toolCalls.length > 0 ? "tool_calls" : "stop", model: "fake", provider: "fake" }) as unknown as AIChatResult;
    const run = async (turns: AIChatResult[]) => {
        const requests: AIChatRequest[] = [];
        const result = await runToolLoop(async request => { requests.push(request); return turns.shift()!; },
            { messages: [{ role: "user", content: "Who is on my team?" }] }, [team], { purpose: "test" });
        return { result, requests };
    };
    const lastOf = (request: AIChatRequest) => String(request.messages[request.messages.length - 1].content);

    it("runs a call whose optional arguments came as null", async () => {
        const { result, requests } = await run([turn("", [{ id: "1", name: "team", arguments: { q: null } }]), turn("Lucia.")]);
        expect(result.toolCalls.map(call => [call.status, call.call.arguments])).toEqual([["ok", {}]]);
        // The model reads its own call before the result of the tool
        expect(requests[1].messages[1]).toEqual({ role: "assistant", content: "", toolCalls: [{ id: "1", name: "team", arguments: {} }] });
        expect(result.text).toBe("Lucia.");
    });

    it("an answer after calls that all failed goes back once, and the second one stands", async () => {
        const { result, requests } = await run([turn("", [{ id: "1", name: "team", arguments: { q: 3 } }]), turn("Ana, Carlos and Diana."), turn("I could not read it.")]);
        expect(lastOf(requests[2])).toBe(NOTHING_WAS_READ);
        expect(result.text).toBe("I could not read it.");
        expect(result.modelCalls).toBe(3);
    });

    it("an answer with blanks instead of the data goes back once", async () => {
        const { result, requests } = await run([turn("", [{ id: "1", name: "team", arguments: {} }]), turn("It is [name of the person]."), turn("It is Lucia.")]);
        expect(lastOf(requests[2])).toBe(IT_HAS_BLANKS);
        expect(result.text).toBe("It is Lucia.");
    });
});
