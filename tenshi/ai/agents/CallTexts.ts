import { catalogTools } from "tenshi/mcp/server/McpCatalog";
import { toolPersonOf } from "tenshi/mcp/server/ToolPerson";
import { currentOrganizationId } from "tenshi/tenancy/TenantContext";

/*
    3.1.24: how the person who approves a call reads its values. A model sends codes ("role_code": "CUSTOMER"); the tool
    says what each one is for a person, in their language ("Collaborator"), with `texts` of its declaration. They go in the
    detail of the pause (`texts`) beside the exact arguments, never instead of them. Nothing to say: no `texts`.
*/
export async function callTextsOf(toolName: string | null, args: Record<string, unknown>, userId: string | null): Promise<{ texts?: Record<string, string> }> {
    const texts = toolName === null ? undefined : catalogTools().find(tool => tool.name === toolName)?.texts;
    if (texts === undefined || userId === null) return {};
    try {
        const read = await texts(args, await toolPersonOf(userId, currentOrganizationId()));
        return Object.keys(read).length === 0 ? {} : { texts: read };
    } catch (error) {
        // The person still sees the exact arguments: a text that cannot be read never stops an approval
        console.warn(`AI: the texts of the tool "${toolName}" could not be read: ${String((error as Error)?.message ?? error)}`);
        return {};
    }
}
