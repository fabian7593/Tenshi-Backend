import { AITaskDefinition, TaskChoice, TaskPerson } from "@TenshiJS/ai/tasks/AITasks";
import type { ToolPerson } from "@TenshiJS/modules/defineModule";
import { OrganizationService } from "@TenshiJS/builtin/organization/services/OrganizationService";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { roleTextIn } from "@TenshiJS/rbac/RoleTexts";
import type { JsonSchema } from "@TenshiJS/ai/json/JsonSchema";

/*
    3.1.24: the tasks of Tenshi about the team (AI.TASKS.SAMPLES), beside the tools they use (mcpTools of
    OrganizationsModule). Who may not use a tool does not see its task, and an invitation waits for an approval in the chat
    like any change. Their texts in each language are in tenshi/data/json/i18n/ai.<language>.json (tasks.<name>.*).
*/

/** The roles [person] may give to somebody of the company: the ones the company gives, below their own. */
async function rolesToGive(person: Pick<TaskPerson, "organizationId" | "isAdmin" | "role" | "language">): Promise<TaskChoice[]> {
    if (person.organizationId === null) return [];
    const service = getPermissionService();
    const own = await service.organizationRoles(person.organizationId);
    const codes = new Set(own.map(role => role.code));
    const level = person.isAdmin ? Number.POSITIVE_INFINITY : await service.levelOf(person.role, person.organizationId);
    return [...own, ...(await service.roles()).filter(role => !codes.has(role.code))]
        .filter(role => role.isOrgAssignable === true && role.level < level)
        .sort((a, b) => a.level - b.level || a.code.localeCompare(b.code))
        .map(role => ({ value: role.code, label: roleTextIn(role, person.language).name }));
}

/**
 * The role of an invitation as the person who approves it reads it ("Collaborator", not "CUSTOMER"), also when the model
 * left it out. A code that is not a role has no text: the card shows it as it is.
 */
export async function invitationTexts(args: Record<string, unknown>, person: ToolPerson): Promise<Record<string, string>> {
    const code = typeof args.role_code === "string" && args.role_code !== "" ? args.role_code : OrganizationService.memberRoleCode();
    const service = getPermissionService();
    const own = person.organizationId === null ? [] : await service.organizationRoles(person.organizationId);
    const role = own.find(item => item.code === code) ?? (await service.roles()).find(item => item.code === code);
    return role === undefined ? {} : { role_code: roleTextIn(role, person.language).name };
}

/**
 * 3.1.27: the arguments of an invitation for this person: the roles they may give, by name. A model that could write any code made
 * one up ("COLLABORATOR"), the person approved it and the invitation failed after that.
 */
export async function invitationArguments(person: ToolPerson): Promise<{ inputSchema?: JsonSchema }> {
    const roles = await rolesToGive({ organizationId: person.organizationId, language: person.language, role: person.role ?? null, isAdmin: person.isAdmin === true });
    if (roles.length === 0) return {};
    const names = roles.map(role => `${role.value} = ${role.label}`).join("; ");
    return {
        inputSchema: {
            type: "object", additionalProperties: false, required: ["email"],
            properties: {
                email: { type: "string", description: "The email of the person to invite" },
                role_code: { type: "string", enum: roles.map(role => role.value), description: `The code of the role: ${names}. Leave it out when nobody said a role` },
            },
        },
    };
}

export const TEAM_TASKS: AITaskDefinition[] = [
    {
        name: "team-summary", sample: true,
        title: "My team at a glance",
        description: "Who is in the team, with their roles.",
        text: "Who is in the team? List each person with their name and their role, and say how many people have each role.",
        uses: { app: true, sources: false, web: false },
        tools: ["organization_members", "organization_roles"],
    },
    {
        name: "invite-person", sample: true,
        title: "Invite a person",
        description: "The invitation goes by email, after you approve it.",
        text: "Invite [email] to the team. The code of their role is: [role].",
        fields: [{ name: "email", kind: "email" }, { name: "role", kind: "choice", choices: rolesToGive }],
        uses: { app: true, sources: false, web: false },
        tools: ["organization_invite"],
    },
];
