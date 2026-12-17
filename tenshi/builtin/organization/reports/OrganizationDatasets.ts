import type { DatasetChoice, DatasetDefinition, ReportPerson } from "@TenshiJS/reports/DatasetDefinition";
import { User } from "@TenshiJS/entity/User";
import { Organization } from "@TenshiJS/entity/Organization";
import { OrganizationMember } from "@TenshiJS/entity/OrganizationMember";
import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { roleTextIn } from "@TenshiJS/rbac/RoleTexts";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";

/*
    3.1.25: what the reports may ask about a company (tenshi/reports/DatasetDefinition.ts): its team and its invitations; and, for the
    super admin, the companies of the platform.
*/

/** The roles a person of the company may have, as [person] reads them: a role of the platform (the super admin) is never named here. */
async function roleChoices(person: ReportPerson): Promise<DatasetChoice[]> {
    const service = getPermissionService();
    const own = person.organizationId === null ? [] : await service.organizationRoles(person.organizationId);
    const codes = new Set(own.map(role => role.code));
    return [...own, ...(await service.roles()).filter(role => role.isOrgAssignable === true && !codes.has(role.code))].map(role => ({ value: role.code, label: roleTextIn(role, person.language).name }));
}

export const ORGANIZATION_DATASETS: DatasetDefinition[] = [
    {
        name: "members", entity: OrganizationMember, scope: "company", permission: ORGANIZATION_PERMISSIONS.MEMBER_READ, when: isMultiTenant,
        label: "Team", description: "The people of the company: who they are, their role and since when", date: "joined",
        where: [{ column: "is_deleted", is: 0 }],
        relations: [{ name: "user", entity: User, on: "user_id" }],
        fields: [
            { name: "person", label: "Person", type: "text", of: "user", columns: ["first_name", "last_name"], identity: true },
            { name: "role", label: "Role", type: "choice", column: "role_code", choices: roleChoices },
            {
                name: "status", label: "Status", type: "choice", column: "status",
                choices: [{ value: "active", label: "Active" }, { value: "suspended", label: "Suspended" }, { value: "removed", label: "Removed" }],
            },
            { name: "joined", label: "Joined", type: "date", column: "created_date" },
            { name: "last_used", label: "Last visit", type: "date", column: "last_used_at" },
            { name: "email", label: "Email", type: "text", of: "user", column: "email", sensitive: true },
        ],
    },
    {
        name: "invitations", entity: OrganizationInvitation, scope: "company", permission: ORGANIZATION_PERMISSIONS.INVITE, when: isMultiTenant,
        label: "Invitations", description: "The invitations to join the company: their role and whether they were accepted", date: "sent",
        where: [{ column: "is_deleted", is: 0 }],
        relations: [{ name: "inviter", entity: User, on: "invited_by" }],
        fields: [
            { name: "role", label: "Role", type: "choice", column: "role_code", choices: roleChoices },
            {
                name: "status", label: "Status", type: "choice", column: "status",
                choices: [{ value: "pending", label: "Pending" }, { value: "accepted", label: "Accepted" }, { value: "revoked", label: "Canceled" }],
            },
            { name: "inviter", label: "Invited by", type: "text", of: "inviter", columns: ["first_name", "last_name"], identity: true },
            { name: "sent", label: "Sent", type: "date", column: "created_date" },
            { name: "accepted", label: "Accepted on", type: "date", column: "accepted_date" },
            { name: "email", label: "Email", type: "text", column: "email", sensitive: true },
        ],
    },
    {
        name: "companies", entity: Organization, scope: "platform", when: isMultiTenant,
        label: "Companies", description: "The companies of the platform: their state and when they were created", date: "created",
        where: [{ column: "is_deleted", is: 0 }],
        relations: [{ name: "parent", entity: Organization, on: "parent_id" }],
        fields: [
            { name: "company", label: "Company", type: "text", column: "name" },
            {
                name: "status", label: "Status", type: "choice", column: "status",
                choices: [{ value: "active", label: "Active" }, { value: "suspended", label: "Suspended" }, { value: "closed", label: "Closed" }],
            },
            { name: "agency", label: "Agency", type: "text", of: "parent", column: "name", identity: true },
            { name: "created", label: "Created", type: "date", column: "created_date" },
            { name: "closed", label: "Closed on", type: "date", column: "closed_date" },
        ],
    },
];
