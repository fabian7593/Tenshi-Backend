import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { Organization } from "@TenshiJS/entity/Organization";
import { OrganizationMember } from "@TenshiJS/entity/OrganizationMember";
import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";
import { OrganizationSupportVisit } from "@TenshiJS/entity/OrganizationSupportVisit";
import { OrganizationRetiredSlug } from "@TenshiJS/entity/OrganizationRetiredSlug";
import { OrganizationAgencyRule } from "@TenshiJS/entity/OrganizationAgencyRule";
import { OrganizationClientAssignment } from "@TenshiJS/entity/OrganizationClientAssignment";
import OrganizationBrandingRoutes from "@TenshiJS/builtin/organization/routers/OrganizationBrandingRoutes";
import AgencyRoutes from "@TenshiJS/builtin/organization/routers/AgencyRoutes";
import OrganizationRoutes from "@TenshiJS/builtin/organization/routers/OrganizationRoutes";
import OrganizationConsoleRoutes from "@TenshiJS/builtin/organization/routers/OrganizationConsoleRoutes";
import OrganizationMemberRoutes from "@TenshiJS/builtin/organization/routers/OrganizationMemberRoutes";
import OrganizationInvitationRoutes from "@TenshiJS/builtin/organization/routers/OrganizationInvitationRoutes";
import OrganizationRoleRoutes from "@TenshiJS/builtin/organization/routers/OrganizationRoleRoutes";
import { organizationPrivacyHandler } from "@TenshiJS/builtin/organization/privacy/OrganizationPrivacy";
import { organizationClosingService } from "@TenshiJS/builtin/organization/services/OrganizationClosingService";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { PLAN_FIT_EVENTS, reconcilePlanFit } from "@TenshiJS/builtin/organization/services/PlanFitEnforcement";
import { SubscriptionEventPayload } from "@TenshiJS/events/TenshiEvents";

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
    routes: () => [new OrganizationRoutes(), new OrganizationConsoleRoutes(), new OrganizationMemberRoutes(), new OrganizationInvitationRoutes(), new OrganizationRoleRoutes(), new OrganizationBrandingRoutes(), new AgencyRoutes()],
    entities: [Organization, OrganizationMember, OrganizationInvitation, OrganizationSupportVisit, OrganizationRetiredSlug, OrganizationAgencyRule, OrganizationClientAssignment],
    migrations: [coreModuleMigrationsDir("organization")],
    tenantEntities: [
        { entity: OrganizationMember, column: "organization_id" },
        { entity: OrganizationInvitation, column: "organization_id" },
    ],
    privacy: [organizationPrivacyHandler],
    // 2.1p: after every change of a subscription, what the company has active is fitted to its plan (paused, never deleted; see
    // PlanFitEnforcement.ts). Sync: the events arrive after the commit, and the answer of a cancel already shows what was paused
    subscribers: (bus) => {
        const fit = async (event: SubscriptionEventPayload): Promise<void> => {
            if (event.organizationId) await reconcilePlanFit(event.organizationId, { context: event.context, payerUserId: event.userId });
        };
        for (const name of PLAN_FIT_EVENTS) bus.on(name, fit, { mode: "sync", name: `organizations:plan-fit:${name}` });
    },
    jobs: [
        // B7: closes the organizations whose scheduled closing day (the last paid day) has come; due-date based, so running late is harmless
        { name: "tenshi:organization-closings", cron: "*/10 * * * *", handler: async () => { await organizationClosingService().runDueClosings(); } },
    ],
    permissions: [
        {
            key: ORGANIZATION_PERMISSIONS.LIST, description: "See every organization of the platform", scope: "platform",
            texts: {
                en: { name: "See all organizations", description: "See every organization of the platform, with its members, plan and credits." },
                es: { name: "Ver todas las organizaciones", description: "Ver todas las organizaciones de la plataforma, con sus miembros, plan y créditos." },
            },
        },
        // Any account can create an organization (it becomes its owner): take it from the client role to stop it
        {
            key: ORGANIZATION_PERMISSIONS.CREATE, description: "Create an organization (its creator becomes its owner)", grantTo: ["admin", "client"],
            texts: {
                en: { name: "Create organizations", description: "Create an organization. Whoever creates it becomes its owner." },
                es: { name: "Crear organizaciones", description: "Crear una organización. Quien la crea queda como su dueño." },
            },
        },
        {
            key: ORGANIZATION_PERMISSIONS.UPDATE, description: "Rename the active organization", grantTo: ["admin", "owner"],
            texts: {
                en: { name: "Edit the organization", description: "Change the name of the organization and, when branding is on, its logo, color, display name and sign-in address." },
                es: { name: "Editar la organización", description: "Cambiar el nombre de la organización y, si la marca está activa, su logo, color, nombre para mostrar y dirección de entrada." },
            },
        },
        {
            key: ORGANIZATION_PERMISSIONS.CLOSE, description: "Close the active organization (its data stays)", grantTo: ["owner"],
            texts: {
                en: { name: "Close the organization", description: "Close the organization. Nothing is deleted; with a paid period left it closes on the last paid day." },
                es: { name: "Cerrar la organización", description: "Cerrar la organización. No se borra nada; si queda un período pagado, se cierra el último día pagado." },
            },
        },
        // Multi-tenant: the owner hands the ownership to another member and becomes an admin; an admin never does
        {
            key: ORGANIZATION_PERMISSIONS.TRANSFER, description: "Transfer the ownership of the active organization to another member", grantTo: ["owner"],
            texts: {
                en: { name: "Transfer ownership", description: "Hand the organization over to another member. You become an administrator." },
                es: { name: "Transferir la propiedad", description: "Pasar la organización a otro miembro. Tú quedas como administrador." },
            },
        },
        {
            key: ORGANIZATION_PERMISSIONS.MEMBER_READ, description: "See the members of the active organization", grantTo: ["admin", "owner"],
            texts: {
                en: { name: "See members", description: "See who belongs to the organization and their roles." },
                es: { name: "Ver miembros", description: "Ver quién pertenece a la organización y qué rol tiene." },
            },
        },
        {
            key: ORGANIZATION_PERMISSIONS.MEMBER_MANAGE, description: "Add, change and remove members (below the own level)", grantTo: ["admin", "owner"],
            texts: {
                en: { name: "Manage members", description: "Add members, change their role or suspend them, and remove them. Only people below your own level." },
                es: { name: "Gestionar miembros", description: "Agregar miembros, cambiar su rol o suspenderlos, y quitarlos. Solo a personas de un nivel menor al tuyo." },
            },
        },
        {
            key: ORGANIZATION_PERMISSIONS.INVITE, description: "Invite to the active organization and revoke its invitations", grantTo: ["admin", "owner"],
            texts: {
                en: { name: "Invite people", description: "Invite people by email or by link, send an invitation again and cancel it." },
                es: { name: "Invitar personas", description: "Invitar personas por correo o por enlace, enviar de nuevo una invitación y cancelarla." },
            },
        },
        {
            key: ORGANIZATION_PERMISSIONS.ROLE_MANAGE, description: "Edit the roles of the active organization (below the own level)", grantTo: ["owner"],
            texts: {
                en: { name: "Manage roles", description: "Edit the roles of the organization and create its own roles. Only roles below your own level." },
                es: { name: "Gestionar roles", description: "Editar los roles de la organización y crear roles propios. Solo roles por debajo de tu nivel." },
            },
        },
        // The agency shape (TENANCY.SUB_ACCOUNTS, 2.1l.2): the permissions only matter while the switch is on
        {
            key: ORGANIZATION_PERMISSIONS.CLIENT_READ, description: "See the client workspaces of the active organization (an agency) and their overview", grantTo: ["admin", "owner"],
            texts: {
                en: { name: "See client workspaces", description: "See the client workspaces of the agency, the rules of its team access and an overview of the numbers of each workspace." },
                es: { name: "Ver espacios de clientes", description: "Ver los espacios de clientes de la agencia, las reglas de acceso de su equipo y un resumen de los números de cada espacio." },
            },
        },
        {
            key: ORGANIZATION_PERMISSIONS.CLIENT_MANAGE, description: "Create client workspaces, write the access rules of the team and assign people to them (below the own level)", grantTo: ["admin", "owner"],
            texts: {
                en: { name: "Manage client workspaces", description: "Create client workspaces, decide with which role each role of the agency enters them, and assign people to workspaces. Only roles below your own level." },
                es: { name: "Gestionar espacios de clientes", description: "Crear espacios de clientes, decidir con qué rol entra a ellos cada rol de la agencia y asignar personas a los espacios. Solo roles por debajo de tu nivel." },
            },
        },
        {
            key: ORGANIZATION_PERMISSIONS.CLIENT_TRANSFER, description: "Hand a client workspace over to its client (a new owner)", grantTo: ["owner"],
            texts: {
                en: { name: "Hand over client workspaces", description: "Hand a client workspace over to its client: a person of the client becomes its owner and the client decides if the agency stays." },
                es: { name: "Entregar espacios de clientes", description: "Entregar un espacio de cliente a su cliente: una persona del cliente pasa a ser su dueña y el cliente decide si la agencia se queda." },
            },
        },
        // The platform console: granted to no role, so only the super admin (who has everything) holds them
        {
            key: ORGANIZATION_PERMISSIONS.SUSPEND, description: "Suspend and reactivate any company of the platform", scope: "platform", grantTo: [],
            texts: {
                en: { name: "Suspend organizations", description: "Suspend a company (nobody can enter, billing pauses) and reactivate it." },
                es: { name: "Suspender organizaciones", description: "Suspender una empresa (nadie puede entrar y los cobros se pausan) y reactivarla." },
            },
        },
        {
            key: ORGANIZATION_PERMISSIONS.SUPPORT_ACCESS, description: "Enter any company as support, with a reason", scope: "platform", grantTo: [],
            texts: {
                en: { name: "Enter as support", description: "Enter a company as support, with a reason and for a limited time. What a visit may do is TENANCY.SUPPORT_ACCESS." },
                es: { name: "Entrar como soporte", description: "Entrar a una empresa como soporte, con un motivo y por un tiempo limitado. Lo que puede hacer una visita lo fija TENANCY.SUPPORT_ACCESS." },
            },
        },
        {
            key: "ui.organizations", description: "The screens of the organizations and the switch of organization", grantTo: ["admin", "client"],
            texts: {
                en: { name: "Organization screens", description: "Show the organization screens and the switch between organizations." },
                es: { name: "Pantallas de organizaciones", description: "Mostrar las pantallas de organizaciones y el cambio entre organizaciones." },
            },
        },
    ],
    auditedActions: [
        "organization.created", "organization.updated", "organization.closed", "organization.closing_scheduled", "organization.closing_canceled",
        "organization.member_added", "organization.member_changed", "organization.member_removed",
        "organization.invitation_created", "organization.invitation_accepted", "organization.invitation_revoked", "organization.invitation_resent",
        "organization.switched", "organization.ownership_transferred",
        "organization.client_created", "organization.client_entered", "organization.agency_rule_changed", "organization.client_assignment_changed", "organization.client_transferred", "organization.agency_access_changed",
        "organization.client_paused", "organization.client_resumed",
        "organization.role_created", "organization.role_updated", "organization.role_deleted", "organization.role_reset",
        "organization.suspended", "organization.reactivated", "organization.support_started", "organization.support_ended",
    ],
});
