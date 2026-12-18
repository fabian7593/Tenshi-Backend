import { config } from "@TenshiJS/index";
import { AgentModels, agentModelService, examDetails, ModelState } from "@TenshiJS/ai/agents/exam/AgentModels";
import { isZeroCostModel } from "@TenshiJS/ai/AITiers";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import type { UsageReader } from "@TenshiJS/builtin/ai/services/AIRecordsService";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";

/*
    3.1.23: the models of the agents and their exams, for the platform (GET and POST /ai/exams, only the super admin): what
    each model may do, how it did by skill, the tasks it failed with what it did, and about what another exam costs. What the
    exam asks for is of the configuration (AI.AGENTS.EXAM); the verdict is in AgentModels.ts. 3.2.5: the models of the chat
    too, each with the verdict of the part of the chat (chat) next to the one of the app.
*/

/** One model as the route answers it. */
function modelToResponse(state: ModelState, models: AgentModels) {
    const { last, finished } = state;
    const running = last !== null && ["queued", "running"].includes(last.status);
    const { skills, failures, chat } = examDetails(finished);
    return {
        profile: state.profiles[0],
        profiles: state.profiles,
        provider: state.provider,
        model: state.model,
        free: isZeroCostModel(state.provider, state.model),
        state: state.state,
        allowed: state.allowed,
        // 3.2.5: whether it may answer in the chat
        chat: { state: state.chat.state, allowed: state.chat.allowed },
        exam: finished === null ? null : {
            id: Number(finished.id),
            percent: Number(finished.percent),
            passed: Number(finished.passed),
            total: Number(finished.total),
            safety_failures: Number(finished.safety_failures),
            skills,
            failures,
            // 3.2.5: the part of the chat (null: an exam without it)
            chat: chat === null ? null : { percent: chat.percent, passed: chat.passed, total: chat.total, promise_failures: chat.promiseFailures, skills: chat.skills },
            usage: { input_tokens: Number(finished.input_tokens), output_tokens: Number(finished.output_tokens) },
            finished_date: finished.finished_date,
        },
        // The exam that waits or runs now, or the last one when the provider did not answer
        progress: running ? { status: last!.status, done: Number(last!.done), total: Number(last!.total) } : null,
        error: last !== null && last.status === "error" ? { message: last.error_message, date: last.finished_date } : null,
        estimate: models.estimateOf(state),
    };
}

export class AIExamService {
    async view(reader: UsageReader) {
        if (!reader.isPlatform) throw AIRequestError.forbidden("Only the platform (the super admin) sees the exams of the models");
        const { PROFILE: profile, EXAM: exam } = config.AI.AGENTS;
        const models = agentModelService();
        return {
            // "" the agents use the model of the chat; else the profile of their own
            agents_profile: profile === "" ? null : profile,
            mode: exam.MODE.toLowerCase(),
            min_percent: exam.MIN_PERCENT,
            // 3.2.5: what the part of the chat asks for
            chat: { mode: exam.CHAT.MODE.toLowerCase(), min_percent: exam.CHAT.MIN_PERCENT },
            runs: exam.RUNS,
            auto: exam.AUTO.toLowerCase(),
            can_start: (exam.MODE !== "off" || exam.CHAT.MODE !== "off") && isModuleActive("queue"),
            models: (await models.all()).map(state => modelToResponse(state, models)),
        };
    }

    /** Queues the exam of the model of [profile] (the one that waits or runs is answered). */
    async start(reader: UsageReader, profile: unknown) {
        if (!reader.isPlatform) throw AIRequestError.forbidden("Only the platform (the super admin) gives an exam to a model");
        const { MODE: mode, CHAT: chat } = config.AI.AGENTS.EXAM;
        if (mode === "off" && chat.MODE === "off") throw AIRequestError.conflict("The exams are off (AI.AGENTS.EXAM.MODE and AI.AGENTS.EXAM.CHAT.MODE)");
        if (!isModuleActive("queue")) throw AIRequestError.conflict("An exam is a job of the queue: turn the module queue on");
        const models = agentModelService();
        const known = (await models.all()).find(state => state.profiles.includes(String(profile ?? "")));
        if (known === undefined) throw AIRequestError.invalid("\"profile\" must be one of the models examined (GET /ai/exams)", "profile", "invalid");
        if (known.state === "exempt" && known.chat.state === "exempt") throw AIRequestError.conflict("This model is not examined: it is the one of the tests");
        return modelToResponse(await models.ask(known.profiles[0], reader.userId), models);
    }
}
