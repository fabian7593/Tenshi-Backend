import { AgentRunDefinition } from "@TenshiJS/ai/agents/AgentRuns";
import { aiAppService, CHAT_RUN } from "@TenshiJS/builtin/ai/services/AIAppService";
import { aiChatService, ChatRunInput } from "@TenshiJS/builtin/ai/services/AIChatService";

/*
    3.1.23: the run of a change the chat wants to make in the app (d29). Only the chat begins it (AIChatService), already
    waiting for an approval; with the decision of the person the worker goes on from its checkpoint: it makes the change (or
    tells the model it was rejected) and the answer of the model enters the conversation. It is in the list of the runs like
    any other, but not in the catalog.
*/

export const chatRun: AgentRunDefinition<ChatRunInput> = {
    name: CHAT_RUN,
    description: "Goes on with an answer of the chat after the person approves or rejects a change in the app",
    readInput: () => {
        throw new Error(`The run "${CHAT_RUN}" begins in the chat (POST /ai/chat)`);
    },
    run: async (orchestrator, input) => {
        const userId = orchestrator.userId;
        if (userId === null) throw new Error(`The run "${CHAT_RUN}" needs its person`);
        // The question is the input of its first step: with it the tools are chosen again the same way (the ones of now: a
        // permission the person lost since is no longer there)
        const question = orchestrator.steps()[0]?.input ?? "";
        const tools = await aiAppService().toolsFor(userId, input.level, question);
        const output = await orchestrator.runAgent(
            { name: CHAT_RUN, role: await aiChatService().systemOfRun(userId, input), profile: input.profile, tools }, question);
        // The sources of the question are not kept with the run: a number that cites them would lead nowhere
        return output.text.replace(/[ \t]?\[\d{1,3}\]/g, "");
    },
};
