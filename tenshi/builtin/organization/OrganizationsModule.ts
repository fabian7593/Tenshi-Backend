import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { registerAITask } from "@TenshiJS/ai/tasks/AITasks";
import { invitationArguments, invitationTexts, TEAM_TASKS } from "@TenshiJS/builtin/organization/ai/TeamTasks";
import { Organization } from "@TenshiJS/entity/Organization";
import { OrganizationMember } from "@TenshiJS/entity/OrganizationMember";
import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";
import { OrganizationSupportVisit } from "@TenshiJS/entity/OrganizationSupportVisit";
import { OrganizationRetiredSlug } from "@TenshiJS/entity/OrganizationRetiredSlug";
import { OrganizationAgencyRule } from "@TenshiJS/entity/OrganizationAgencyRule";
import { OrganizationClientAssignment } from "@TenshiJS/entity/OrganizationClientAssignment";
import OrganizationBrandingRoutes from "@TenshiJS/builtin/organization/routers/OrganizationBrandingRoutes";
import PublicDomainRoutes from "@TenshiJS/builtin/organization/routers/PublicDomainRoutes";
import AgencyRoutes from "@TenshiJS/builtin/organization/routers/AgencyRoutes";
import OrganizationRoutes from "@TenshiJS/builtin/organization/routers/OrganizationRoutes";
import OrganizationConsoleRoutes from "@TenshiJS/builtin/organization/routers/OrganizationConsoleRoutes";
import OrganizationMemberRoutes from "@TenshiJS/builtin/organization/routers/OrganizationMemberRoutes";
import OrganizationInvitationRoutes from "@TenshiJS/builtin/organization/routers/OrganizationInvitationRoutes";
import OrganizationRoleRoutes from "@TenshiJS/builtin/organization/routers/OrganizationRoleRoutes";
import { organizationPrivacyHandler } from "@TenshiJS/builtin/organization/privacy/OrganizationPrivacy";
import { organizationClosingService } from "@TenshiJS/builtin/organization/services/OrganizationClosingService";
import { organizationDomainService } from "@TenshiJS/builtin/organization/services/OrganizationDomain";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { PLAN_FIT_EVENTS, reconcilePlanFit } from "@TenshiJS/builtin/organization/services/PlanFitEnforcement";
import { SubscriptionEventPayload } from "@TenshiJS/events/TenshiEvents";
import { brandingMode, customDomainsOn } from "@TenshiJS/builtin/organization/services/OrganizationBranding";
import { CLIENT_WORKSPACES_METRIC } from "@TenshiJS/builtin/organization/services/AgencyService";
import { SEATS_METRIC, seatPricingAvailable } from "@TenshiJS/billing/SeatPricing";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { ORGANIZATION_DATASETS } from "@TenshiJS/builtin/organization/reports/OrganizationDatasets";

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
    routes: () => [new OrganizationRoutes(), new OrganizationConsoleRoutes(), new OrganizationMemberRoutes(), new OrganizationInvitationRoutes(), new OrganizationRoleRoutes(), new OrganizationBrandingRoutes(), new PublicDomainRoutes(), new AgencyRoutes()],
    entities: [Organization, OrganizationMember, OrganizationInvitation, OrganizationSupportVisit, OrganizationRetiredSlug, OrganizationAgencyRule, OrganizationClientAssignment],
    migrations: [coreModuleMigrationsDir("organization")],
    tenantEntities: [
        { entity: OrganizationMember, column: "organization_id" },
        { entity: OrganizationInvitation, column: "organization_id" },
    ],
    privacy: [organizationPrivacyHandler],
    // 2.1p: after every change of a subscription, what the company has active is fitted to its plan (paused, never deleted; see
    // PlanFitEnforcement.ts). Sync: the events arrive after the commit, and the answer of a cancel already shows what was paused
    // 3.1.24: the tasks about the team in the chat (AI.TASKS.SAMPLES)
    onLoad: () => {
        for (const task of TEAM_TASKS) registerAITask(task);
    },
    subscribers: (bus) => {
        const fit = async (event: SubscriptionEventPayload): Promise<void> => {
            if (event.organizationId) await reconcilePlanFit(event.organizationId, { context: event.context, payerUserId: event.userId });
        };
        for (const name of PLAN_FIT_EVENTS) bus.on(name, fit, { mode: "sync", name: `organizations:plan-fit:${name}` });
    },
    jobs: [
        // B7: closes the organizations whose scheduled closing day (the last paid day) has come; due-date based, so running late is harmless
        { name: "tenshi:organization-closings", cron: "*/10 * * * *", handler: async () => { await organizationClosingService().runDueClosings(); } },
        // 2.1q: once a day, the custom domains that were proved: 3 days without the TXT record turn one off, the record back turns it on
        { name: "tenshi:custom-domains", cron: "40 4 * * *", handler: async () => { await organizationDomainService().checkDue(); } },
    ],
    // The names and descriptions people read are in tenshi/data/json/i18n/permissions.<language>.json, by the key of the permission
    // 3.1.25: what it opens to the reports (module reports)
    datasets: ORGANIZATION_DATASETS,
    planFeatures: [
        { code: "branding", group: "company", available: () => brandingMode() !== "off" },
        { code: "white_label", group: "company", available: () => brandingMode() === "white_label" },
        { code: "custom_domain", group: "company", available: customDomainsOn },
    ],
    planLimits: [
        { metric: SEATS_METRIC, group: "company", available: seatPricingAvailable },
        { metric: CLIENT_WORKSPACES_METRIC, group: "company", whenEmpty: "none", available: () => ConfigManager.getInstance().getConfig().TENANCY.SUB_ACCOUNTS },
    ],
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
        { key: ORGANIZATION_PERMISSIONS.ROLE_MANAGE, description: "Edit the roles of the active organization (below the own level)", grantTo: ["owner"] },
        // The agency shape (TENANCY.SUB_ACCOUNTS, 2.1l.2): the permissions only matter while the switch is on
        { key: ORGANIZATION_PERMISSIONS.CLIENT_READ, description: "See the client workspaces of the active organization (an agency) and their overview", grantTo: ["admin", "owner"] },
        {
            key: ORGANIZATION_PERMISSIONS.CLIENT_MANAGE, grantTo: ["admin", "owner"],
            description: "Create client workspaces, write the access rules of the team and assign people to them (below the own level)",
        },
        { key: ORGANIZATION_PERMISSIONS.CLIENT_TRANSFER, description: "Hand a client workspace over to its client (a new owner)", grantTo: ["owner"] },
        // The platform console: granted to no role, so only the super admin (who has everything) holds them
        { key: ORGANIZATION_PERMISSIONS.SUSPEND, description: "Suspend and reactivate any company of the platform", scope: "platform", grantTo: [] },
        { key: ORGANIZATION_PERMISSIONS.SUPPORT_ACCESS, description: "Enter any company as support, with a reason", scope: "platform", grantTo: [] },
        { key: "ui.organizations", description: "The screens of the organizations and the switch of organization", grantTo: ["admin", "client"] },
    ],
    auditedActions: [
        "organization.created", "organization.updated", "organization.closed", "organization.closing_scheduled", "organization.closing_canceled",
        "organization.member_added", "organization.member_changed", "organization.member_removed",
        "organization.invitation_created", "organization.invitation_accepted", "organization.invitation_revoked", "organization.invitation_resent",
        "organization.switched", "organization.ownership_transferred",
        "organization.client_created", "organization.client_entered", "organization.agency_rule_changed", "organization.client_assignment_changed", "organization.client_transferred", "organization.agency_access_changed",
        "organization.client_paused", "organization.client_resumed",
        "organization.domain_verified", "organization.domain_failed",
        "organization.role_created", "organization.role_updated", "organization.role_deleted", "organization.role_reset",
        "organization.suspended", "organization.reactivated", "organization.support_started", "organization.support_ended",
    ],
    // 3.1.22: what an MCP client and the agents of the app may do here, with the permissions of the person
    mcpTools: [
        {
            name: "organization_members", operation: "GET /organization_member/get_all", permission: "organization.member_read", readOnly: true,
            description: "List the people of the team (the members of the active organization) with their name, email, role and state.",
            arguments: {
                q: "Part of the name or of the email of a person. Leave it out to list everybody",
                role_code: "A code of organization_roles, to list only the people with that role. Leave it out for every role",
            },
            fields: ["first_name", "last_name", "email", "role_code", "status"],
        },
        {
            name: "organization_roles", operation: "GET /organization_role/get_all", permission: "organization.member_read", readOnly: true,
            description: "List the roles a person of the team may have, with their code and name.",
            arguments: {},
            fields: ["code", "name", "description"],
        },
        {
            name: "organization_invite", operation: "POST /organization_invitation/add", permission: "organization.invite",
            description: "Invite an email to the active organization with a role (leave role_code out for the member role); the server sends the invitation email.",
            fixed: { send_email: true },
            // The link goes only by email: its token never reaches a model nor the steps of a run
            hidden: ["token", "accept_url"],
            texts: invitationTexts,
            prepare: invitationArguments,
        },
    ],
});
