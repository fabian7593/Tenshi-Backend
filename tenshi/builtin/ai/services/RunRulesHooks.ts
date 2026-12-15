import { setRunRules } from "@TenshiJS/ai/agents/RunRules";
import { aiRulesService } from "@TenshiJS/builtin/ai/services/AIRulesService";
import { languageOfUser } from "@TenshiJS/i18n/PersonLanguage";

/*
    3.1.22: the rules of the company in the runs of agents (d27). The worker of a run calls these hooks
    inside the organization of the run: the block of the rules goes at the end of the system prompt of
    each agent, and the final output passes the check of the words and the competitors (an output that
    breaks them becomes the message for out of bounds, recorded in the questions stopped).
*/

/** Sets the hooks of tenshi/ai/agents/RunRules (the module ai calls it when it loads). */
export function registerRunRules(): void {
    setRunRules({
        systemSuffix: async (userId) => {
            const service = aiRulesService();
            const [rules, language] = await Promise.all([service.effective(), languageOfUser(userId)]);
            return service.systemBlock(rules, language);
        },
        checkOutput: async (userId, text) => {
            if (text.trim() === "") return text;
            const service = aiRulesService();
            const rules = await service.effective();
            const broke = service.checkAnswer(rules, text);
            if (broke === null) return text;
            await service.record({ userId, isAdmin: false }, broke);
            return service.messageOf(rules, await languageOfUser(userId));
        },
    });
}
