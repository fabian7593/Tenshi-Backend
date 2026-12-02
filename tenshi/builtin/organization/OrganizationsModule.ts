import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { Organization } from "@TenshiJS/entity/Organization";
import { OrganizationMember } from "@TenshiJS/entity/OrganizationMember";
import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";
import OrganizationRoutes from "@TenshiJS/builtin/organization/routers/OrganizationRoutes";
import OrganizationMemberRoutes from "@TenshiJS/builtin/organization/routers/OrganizationMemberRoutes";
import OrganizationInvitationRoutes from "@TenshiJS/builtin/organization/routers/OrganizationInvitationRoutes";
import { organizationPrivacyHandler } from "@TenshiJS/builtin/organization/privacy/OrganizationPrivacy";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";

/**
 * Module organizations (multi-tenant): the organizations, their members (with a role in
 * each one) and the invitations.
 *
 * On by default, so its tables exist in every installation and the schema is the same with
 * TENANCY.MODE = "single" and "multi"; it only works in multi (activeWhen: in single its routes
 * answer 404 with ORGANIZATIONS_SINGLE_MODE). Multi-tenant mode needs it on. Its members and
 * invitations are tenant entities (their organization_id): the generic routes only see the
 * organization of the token.
 */
export const organizationsModule = defineModule({
    name: "organizations",
    version: "2.0.0",
    description: "Organizations, members and invitations (multi-tenant: TENANCY.MODE = multi)",
    enabledByDefault: true,
    activeWhen: () => isMultiTenant(),
    disabledMessage: ConstMessagesJson.ORGANIZATIONS_SINGLE_MODE,
    routes: () => [new OrganizationRoutes(), new OrganizationMemberRoutes(), new OrganizationInvitationRoutes()],
    entities: [Organization, OrganizationMember, OrganizationInvitation],
    migrations: [coreModuleMigrationsDir("organization")],
    tenantEntities: [
        { entity: OrganizationMember, column: "organization_id" },
        { entity: OrganizationInvitation, column: "organization_id" },
    ],
    privacy: [organizationPrivacyHandler],
    permissions: [
        { key: ORGANIZATION_PERMISSIONS.LIST, description: "See every organization of the platform", scope: "platform" },
        // Any account can create an organization (it becomes its owner): take it from the client role to stop it
        { key: ORGANIZATION_PERMISSIONS.CREATE, description: "Create an organization (its creator becomes its owner)", grantTo: ["admin", "client"] },
        { key: ORGANIZATION_PERMISSIONS.UPDATE, description: "Rename the active organization", grantTo: ["admin", "owner"] },
        { key: ORGANIZATION_PERMISSIONS.CLOSE, description: "Close the active organization (its data stays)", grantTo: ["owner"] },
        // Multi-tenant: the owner hands the ownership to another member and becomes an admin; an admin never does
        { key: ORGANIZATION_PERMISSIONS.TRANSFER, description: "Transfer the ownership of the active organization to another member", grantTo: ["owner"] },
        { key: ORGANIZATION_PERMISSIONS.MEMBER_READ, description: "See the members of the active organization", grantTo: ["admin", "owner"] },
        { key: ORGANIZATION_PERMISSIONS.MEMBER_MANAGE, description: "Add, change and remove members (below the own level)", grantTo: ["admin", "owner"] },
        { key: ORGANIZATION_PERMISSIONS.INVITE, description: "Invite to the active organization and revoke its invitations", grantTo: ["admin", "owner"] },
        { key: "ui.organizations", description: "The screens of the organizations and the switch of organization", grantTo: ["admin", "client"] },
    ],
    auditedActions: [
        "organization.created", "organization.updated", "organization.closed",
        "organization.member_added", "organization.member_changed", "organization.member_removed",
        "organization.invitation_created", "organization.invitation_accepted", "organization.invitation_revoked",
        "organization.switched", "organization.ownership_transferred",
    ],
});
