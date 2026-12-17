import type { ToolPerson } from "tenshi/modules/defineModule";
import { languageOfUser } from "tenshi/i18n/PersonLanguage";

/** Who uses a tool, as its functions read it (texts, prepare and card of ModuleMcpTool). */
export async function toolPersonOf(userId: string, organizationId: string | null): Promise<ToolPerson> {
    return { userId, organizationId, language: await languageOfUser(userId) };
}
