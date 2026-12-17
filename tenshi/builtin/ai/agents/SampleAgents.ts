import { AgentField, AgentRunDefinition, readAgentFields } from "@TenshiJS/ai/agents/AgentRuns";
import { appToolsFor } from "@TenshiJS/ai/agents/AppTools";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { languageOfUser } from "@TenshiJS/i18n/PersonLanguage";
import { LANGUAGE_NAMES } from "@TenshiJS/i18n/Languages";
import { knowledgeFor } from "@TenshiJS/builtin/ai/agents/RunSearch";

/*
    3.1.22: the sample agents of the catalog (GET /ai/agents), on with AI.AGENTS.SAMPLES. A SaaS turns
    them off or writes its own the same way (registerAgentRun with a catalog):

      app-task          "Do a task in the app": the person says what to do in words; one agent with the
                        tools of the app the person may use (appToolsFor). Reading runs alone; what
                        changes something (invite a member...) pauses the run until the person approves. 3.1.27: it also
                        looks in the files of the company and in the web, when the person lets it (RunSearch).
      meeting-summary   "Summarize a meeting": the agreements, the tasks (who and by when) and the open
                        questions of the notes of a meeting. No tools.

    Their instructions are prompts of the registry (ai.agents.app_task, ai.agents.meeting_summary); the
    rules of the company are added to them by the worker of the run (RunRules).
*/

export const APP_TASK = "app-task";
export const MEETING_SUMMARY = "meeting-summary";

const APP_TASK_FIELDS: AgentField[] = [{ name: "task", kind: "long_text", required: true, max: 2000 }];
const MEETING_FIELDS: AgentField[] = [{ name: "notes", kind: "long_text", required: true, max: 20000 }];

export const appTaskRun: AgentRunDefinition<{ task: string }> = {
    name: APP_TASK,
    description: "Does a task in the app with the tools of the person; what changes something waits for an approval",
    catalog: {
        title: "Do a task in the app",
        description: "Tell it what to do in your words. It reads what it needs and asks you before it changes anything.",
        fields: APP_TASK_FIELDS,
        estimateCredits: 10,
        usesApp: true,
        asksApproval: true,
        knowledge: ["sources", "general", "web"],
    },
    readInput: (body) => readAgentFields(APP_TASK_FIELDS, body) as { task: string },
    describeInput: (input) => input.task,
    run: async (orchestrator, input) => {
        const tools = await appToolsFor(orchestrator.userId, currentOrganizationId(), {
            // The files are a choice of the person: only the search of RunSearch reads them
            request: input.task, accepts: tool => !/^\/rag(\/|$)/.test(tool.binding.path),
        });
        const look = await knowledgeFor(orchestrator);
        const output = await orchestrator.runAgent({
            name: "worker", prompt: { key: "ai.agents.app_task" }, instructions: look.instructions, tools: [...tools, ...look.tools], maxTokens: 800,
        }, input.task);
        return output.text;
    },
};

export const meetingSummaryRun: AgentRunDefinition<{ notes: string }> = {
    name: MEETING_SUMMARY,
    description: "The agreements, the tasks and the open questions of the notes of a meeting",
    catalog: {
        title: "Summarize a meeting",
        description: "From the notes or the transcript, the agreements and the tasks with who and by when.",
        fields: MEETING_FIELDS,
        estimateCredits: 5,
    },
    readInput: (body) => readAgentFields(MEETING_FIELDS, body) as { notes: string },
    describeInput: (input) => input.notes,
    run: async (orchestrator, input) => {
        // The language of the person by name: a small model keeps the names of the parts in English when told "the language of the notes"
        const language = orchestrator.userId === null ? "en" : await languageOfUser(orchestrator.userId);
        const output = await orchestrator.runAgent({
            name: "summarizer", prompt: { key: "ai.agents.meeting_summary", values: { language: LANGUAGE_NAMES[language] } }, maxTokens: 800,
        }, input.notes);
        return output.text;
    },
};

/** The sample agents, by name. */
export const SAMPLE_AGENTS: Record<string, AgentRunDefinition> = { [APP_TASK]: appTaskRun, [MEETING_SUMMARY]: meetingSummaryRun };
