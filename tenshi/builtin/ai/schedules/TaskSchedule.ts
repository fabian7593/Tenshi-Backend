import { config } from "@TenshiJS/index";
import { isAIPieceOn, isAIPieceUsable } from "@TenshiJS/ai/AIFeatures";
import { AIViewer } from "@TenshiJS/ai/memory/ConversationStore";
import { systemContext } from "@TenshiJS/events/EventContext";
import { spendCreditsFor } from "@TenshiJS/credits/SpendCredits";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { identityCan, identityOfUser } from "@TenshiJS/rbac/UserIdentity";
import { ScheduleKind, SchedulePerson, ScheduleStop, ScheduleTarget } from "@TenshiJS/schedules/ScheduleKinds";
import { ChatInput, readChatInput } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { aiChatService } from "@TenshiJS/builtin/ai/services/AIChatService";
import { AI_WEB_SEARCH_ACTION, aiKnowledgeService } from "@TenshiJS/builtin/ai/services/AIKnowledgeService";
import { aiTaskService } from "@TenshiJS/builtin/ai/services/AITaskService";

/*
    3.1.26: a task of the AI that runs by itself: the same as the person pressing its card at that hour. Its answer is a
    conversation of theirs, what wants to change something waits for their approval there, and the rules of the company, the
    levels of the plan and the credits are the ones of any question.
*/

const viewerOf = (person: SchedulePerson): AIViewer => ({ userId: person.userId, isAdmin: person.isAdmin, role: person.role });

/** The question of the task [targetId] with its values, as POST /ai/chat { task, tier } reads it. */
async function questionOf(person: SchedulePerson, targetId: string, options: Record<string, unknown>): Promise<{ input: ChatInput; title: string; values: Record<string, unknown> }> {
    const viewer = viewerOf(person);
    if (!(await isAIPieceUsable("tasks", person.userId)) || !(await identityCan(await identityOfUser(person.userId, person.organizationId), "ai.create"))) {
        throw new ScheduleStop("not_available");
    }
    const input = readChatInput({ task: { id: targetId, values: options.values ?? {} }, tier: options.tier }, config.AI);
    const { message, use, used, ownText } = await aiTaskService().prepare(viewer, input.task!, input.use, person.language);
    return { input: { ...input, task: null, message, use, usedTask: used, ownText }, title: used.title, values: input.task!.values };
}

export const taskSchedule: ScheduleKind = {
    kind: "task",
    spends: true,
    files: [],
    isOn: () => isModuleActive("ai") && isAIPieceOn("tasks"),

    async check(person, targetId, options): Promise<ScheduleTarget> {
        const { input, title, values } = await questionOf(person, targetId, options);
        return { targetId, title, options: { values, tier: input.tier } };
    },

    async run(person, work) {
        const viewer = viewerOf(person);
        const { input, title } = await questionOf(person, work.targetId, work.options);
        const knowledge = await aiKnowledgeService().resolve(viewer, input.use, input.tier);
        const ask = (webCredits: number) => aiChatService().send(viewer, {
            ...input, knowledge, webCredits, maxCredits: work.maxCredits,
            eventContext: { ...systemContext(), actorId: person.userId, actorRole: person.role, ...(person.organizationId === null ? {} : { organizationId: person.organizationId }) },
        });
        // A question the rules stopped never searched the web: its price is given back
        const answer = knowledge.web ? await spendCreditsFor(person.userId, AI_WEB_SEARCH_ACTION.code, ask, result => result.stopped?.stage !== "question") : await ask(0);
        if (answer.finish_reason === "out_of_bounds" || answer.stopped) throw new ScheduleStop("rules");
        if (answer.finish_reason === "no_sources" || answer.conversation_id === null) throw new ScheduleStop("no_sources");
        const link = `/ai/chat/${answer.conversation_id}`;
        return answer.run === null ? { status: "done", link, title } : { status: "waiting", link, ref: answer.run.id, title };
    },

    async settled(ref) {
        const rows: Array<{ status: string }> = await (await Database.getInstance()).query("SELECT status FROM ai_runs WHERE id = ?", [ref]);
        const status = rows[0]?.status ?? "canceled";
        if (status === "failed") return "failed";
        // Closed or canceled: the person decided
        return ["completed", "closed", "canceled"].includes(status) ? "done" : null;
    },
};
