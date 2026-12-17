import { setRunRules } from "@TenshiJS/ai/agents/RunRules";
import { aiRulesService } from "@TenshiJS/builtin/ai/services/AIRulesService";
import { aiTierService } from "@TenshiJS/ai/AITiers";
import { languageOfUser } from "@TenshiJS/i18n/PersonLanguage";
import ConfigManager from "tenshi/config/ConfigManager";

/*
    3.1.22: the rules of the company in the runs of agents (d27). The worker of a run calls these hooks
    inside the organization of the run: what was asked passes the check of the topic before the first
    step (3.1.25; its words were checked when it was started), the block of the rules goes at the end of the system prompt of
    each agent, and the final output passes the check of the words and the competitors (an output that
    breaks them becomes the message for out of bounds, recorded in the questions stopped).
*/

const config = ConfigManager.getInstance().getConfig();

/** Sets the hooks of tenshi/ai/agents/RunRules (the module ai calls it when it loads). */
export function registerRunRules(): void {
    setRunRules({
        checkInput: async (userId, text) => {
            const service = aiRulesService();
            const tiers = aiTierService();
            const viewer = { userId, isAdmin: false };
            const [rules, language, access] = await Promise.all([service.effective(), languageOfUser(userId), tiers.accessOfUser(userId)]);
            const profile = await tiers.profileFor("standard", access);
            const { stop } = await service.askCheck(viewer, rules, text, { profile, tier: "standard", language, subject: "agent_task" });
            if (stop === null) return null;
            await service.record(viewer, stop);
            return service.messageOf(rules, language);
        },
        systemSuffix: async (userId) => {
            const service = aiRulesService();
            const [rules, language] = await Promise.all([service.effective(), languageOfUser(userId)]);
            // What the run was asked passed the check before its first step (checkInput)
            return service.systemBlock(rules, language, config.AI.RULES.CHECK.ENABLED);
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
