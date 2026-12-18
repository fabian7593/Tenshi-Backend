import { config } from "@TenshiJS/index";
import { getAIClient } from "@TenshiJS/ai/AI";
import { isAIPieceUsable, notInPlanText } from "@TenshiJS/ai/AIFeatures";
import { aiTierService, OPEN_ACCESS } from "@TenshiJS/ai/AITiers";
import { AIViewer } from "@TenshiJS/ai/memory/ConversationStore";
import { prompts } from "@TenshiJS/ai/prompts/PromptRegistry";
import {
    AIFormDefinition, aiForm, aiForms, aiFormSchema, describeAIFormFields, filledAIFormFields, FORM_COMPLETE_PROMPT, knownAIFormValues,
} from "@TenshiJS/ai/forms/AIForms";
import { activeLanguages } from "@TenshiJS/i18n/ActiveLanguages";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { FormCompleteInput } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { usageToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";

/*
    3.1.12, "Complete with AI" (GET /ai/forms, POST /ai/forms/:id/complete). The AI fills a form registered in the server
    (tenshi/ai/forms/AIForms.ts) from what the person describes, and answers a proposal: it never saves. The screen marks
    each suggested field and the person accepts or discards it, then saves with the usual route of the form.

    A form is offered only while its module is on, and only to who has its permission (the same one of the route that
    saves it): the AI never writes a form the person could not write by hand. The call is charged like a question of the
    chat, at the level asked (standard by default), and recorded with its prompt and version (purpose "form:<key>").

    3.2.3: a form of the platform (AIFormDefinition.platform: the notices for every user) is of the SaaS itself. Whoever runs it
    also has a company to look at the app from inside, and the plan of that company must not close the screen of the platform,
    nor its credits pay it.
*/

const notInPlan = () => AIRequestError.forbidden(notInPlanText("complete")).with({ reason: "not_in_plan", feature: "complete" });

export class AIFormService {
    /** The forms [viewer] may fill with AI now, with their fields and the languages of the translatable ones. */
    async list(viewer: AIViewer) {
        const languages = activeLanguages();
        const usable: AIFormDefinition[] = [];
        const inPlan = await isAIPieceUsable("complete", viewer.userId);
        for (const form of aiForms()) {
            if ((inPlan || form.platform === true) && await this.mayUse(viewer, form)) usable.push(form);
        }
        if (!inPlan && usable.length === 0) throw notInPlan();
        return usable.map(form => ({
            key: form.key,
            module: form.module,
            description: form.description,
            charged: form.platform !== true,
            fields: form.fields.map(field => ({
                name: field.name, type: field.type, translatable: field.translatable === true,
                ...(field.options ? { options: field.options } : {}),
                ...(field.type === "text" || field.type === "long_text" || field.type === "list" ? { max_length: aiFormSchemaMaxLength(form, field.name) } : {}),
            })),
            languages,
        }));
    }

    /** A proposal for the form [key] from [input.description] (and the values already written). Never saves. */
    async complete(viewer: AIViewer, key: string, input: FormCompleteInput) {
        const form = aiForm(key);
        const platform = form?.platform === true;
        if (!platform && !(await isAIPieceUsable("complete", viewer.userId))) throw notInPlan();
        if (form === null || !isModuleActive(form.module)) throw AIRequestError.notFound("Form");
        if (!(await this.mayUse(viewer, form))) {
            throw AIRequestError.forbidden("You may not fill this form: it needs the permission of the route that saves it");
        }
        const languages = activeLanguages();
        const schema = aiFormSchema(form, languages);
        const prompt = await prompts.get(form.prompt ?? FORM_COMPLETE_PROMPT).render({
            app: config.COMPANY?.NAME || "the application",
            form: form.description,
            fields: describeAIFormFields(form),
            languages: languages.join(", "),
            today: new Date().toISOString().slice(0, 10),
        }, { userId: viewer.userId, role: viewer.role ?? null });
        const known = knownAIFormValues(form, input.values, languages);
        const message = Object.keys(known).length > 0
            ? `What the person describes:\n${input.description}\n\nThe values already written (JSON):\n${JSON.stringify(known)}`
            : `What the person describes:\n${input.description}`;
        const tiers = aiTierService();
        const profile = await tiers.profileFor(input.tier, platform ? OPEN_ACCESS : await tiers.accessOfUser(viewer.userId));
        const structured = await getAIClient(profile).structured<Record<string, unknown>>(
            prompt.toRequest(message),
            schema,
            { ...prompt.context({ purpose: `form:${form.key}`, userId: viewer.userId }), tier: input.tier, platform },
            { schemaName: "form" },
        );
        return {
            form: form.key,
            proposal: structured.value,
            // The fields the AI filled: the screen marks them as suggested until the person accepts them
            filled: filledAIFormFields(form, structured.value),
            languages,
            attempts: structured.attempts,
            usage: usageToResponse(structured.usage),
            // 3.2.3: what it cost, with every attempt
            credits: structured.credits,
            model: structured.result.model,
            provider: structured.result.provider,
            prompt: { key: prompt.key, version: prompt.version },
        };
    }

    /** Whether [viewer] has the permission of [form] (in the active organization, in multi-tenant mode). */
    private async mayUse(viewer: AIViewer, form: AIFormDefinition): Promise<boolean> {
        if (!isModuleActive(form.module)) return false;
        if (viewer.isAdmin) return true;
        return (await getPermissionService().check(viewer.role, form.permission, currentOrganizationId())).allowed;
    }
}

/** The maximum length of a text field of [form], as its schema says (for the screen). */
function aiFormSchemaMaxLength(form: AIFormDefinition, name: string): number | null {
    const property = aiFormSchema(form, ["xx"]).properties?.[name];
    const value = property?.type === "object" ? property.properties?.xx : property;
    const limit = value?.type && (value as any).items ? (value as any).items.maxLength : value?.maxLength;
    return typeof limit === "number" ? limit : null;
}
