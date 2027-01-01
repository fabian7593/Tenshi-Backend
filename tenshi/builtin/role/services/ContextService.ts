import ConfigManager from "@TenshiJS/config/ConfigManager";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { isUiKey } from "@TenshiJS/rbac/PermissionCatalog";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { roleTextIn } from "@TenshiJS/rbac/RoleTexts";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { organizationSummaryOf } from "@TenshiJS/tenancy/Memberships";
import { agencyEnabled, agencyTeamAccessOf } from "@TenshiJS/tenancy/AgencyAccess";
import { kindOf } from "@TenshiJS/builtin/organization/utils/OrganizationKinds";
import { supportOfToken } from "@TenshiJS/tenancy/PlatformGuard";
import { PreferenceService } from "@TenshiJS/preferences/PreferenceService";
import { Language } from "@TenshiJS/i18n/Languages";
import { defaultLanguage, pickLanguage } from "@TenshiJS/i18n/PersonLanguage";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import { creationDeniedFor } from "@TenshiJS/builtin/organization/services/OrganizationCreation";
import { pendingInvitationCount } from "@TenshiJS/builtin/organization/services/PendingInvitations";
import { AppliedBranding, OrganizationBrandingService } from "@TenshiJS/builtin/organization/services/OrganizationBranding";
import { supportAccessService } from "@TenshiJS/builtin/organization/services/SupportAccessService";
import { PlanIntentService, SessionPlanIntent } from "@TenshiJS/billing/PlanIntent";
import ConsentRepository from "@TenshiJS/builtin/privacy/repositories/ConsentRepository";
import { newsletterOn } from "@TenshiJS/privacy/NewsConsent";
import { RequiredConsent, missingForAccount } from "@TenshiJS/privacy/RequiredConsents";
import { NewsState, newsStateOf } from "@TenshiJS/services/EmailServices/Newsletter";

/*
    The context of a session (GET /me/context): everything a web needs on every request in one answer, so it
    can build its menu and its guards with one call. The role and its permissions come from the cache of
    PermissionService (no query of their own); the rest is one read of the account, one of the preferences and,
    in multi-tenant mode, one of the name of the organization and one count of the invitations waiting for the account.
*/

/** The answer of GET /me/context. */
export interface SessionContext {
    user: { id: string; email: string; name: string };
    /** name and description in the language of the request for the roles Tenshi ships; as written for a role a company made (description null: none) */
    role: { code: string; name: string | null; description: string | null; level: number; system_key: string | null };
    /**
     * Multi-tenant: the active organization, the role the user has there and, when its closing is scheduled, the moment
     * it closes (closes_at; null: nothing scheduled). null in single mode or with none chosen
     */
    organization: { id: string; name: string | null; role: string; closes_at: string | null; kind: "standard" | "agency" | "client" } | null;
    /**
     * Agency shape (TENANCY.SUB_ACCOUNTS): only for a person of an agency who entered one of its client workspaces: the agency, and the role
     * they have in the agency. null for everybody else, so the people of a client never learn there is an agency
     */
    agency_access: { agency_id: string; agency_name: string; agency_role: string } | null;
    /**
     * Multi-tenant (TENANCY.ORG_BRANDING basic or white_label): the branding of the active company that applies now (its plan includes the
     * feature): the name it shows, its logo address, its accent color and whether the brand of the SaaS is hidden. null in single mode, with
     * no company, with the switch off, or when the plan does not include it (what the company saved is kept, not applied)
     */
    branding: AppliedBranding | null;
    /**
     * Multi-tenant: the support visit of this session (the super admin entered the company with a reason): its mode (read or write),
     * when it ends, why and the company; null when the session is not a visit
     */
    support: { mode: "read" | "write"; until: string; reason: string; organization_id: string } | null;
    /** Whether the account may create a company now (platform role + switch + limit); false in single mode */
    can_create_organization: boolean;
    /** Why it may not: the reason POST /organization/add would answer (organization_limit, creation_not_allowed); null when it may */
    create_organization_denied: "organization_limit" | "creation_not_allowed" | null;
    /** The invitations waiting for the account (what GET /me/invitations lists): 0 with an unproven email or in single mode */
    pending_invitations: number;
    permissions: Array<{ key: string; scope: string }>;
    ui: string[];
    /** The names of the modules that are on */
    modules: string[];
    tenancy: "single" | "multi";
    preferences: { locale: string; theme: string };
    /** The policy of the open sessions (AUTH.SESSIONS): the screen of sessions explains it */
    sessions: { max_per_user: number; on_limit: "close_oldest" | "refuse_new" };
    /**
     * The plan the person chose before paying (PUT /me/plan_intent, or plan_intent of the registration): null when there is none, it
     * expired (PLANS.INTENT_TTL_DAYS), or the module billing is off. It belongs to the person: it is the same in every company. has_plan
     * says whether who pays in this session (the person, or the company) has a plan already
     */
    plan_intent: SessionPlanIntent | null;
    /**
     * The consents of PRIVACY.REQUIRED_CONSENTS the account has not accepted at their current version (a social login, which brings no
     * consents, or a new version of a text); [] when it has them all. The backend only informs: the front end asks and sends POST /privacy/consents
     */
    consents_missing: RequiredConsent[];
    /**
     * The news by email of the person, while the application asks for them (EMAIL.NEWSLETTER.ENABLED); null when it does not. answered
     * false = nobody asked them yet (a social login, or an account from before): the front end asks once and sends PUT /me/profile news_emails
     */
    newsletter: NewsState | null;
}

export class ContextService {

    constructor(private readonly users: UserRepository = new UserRepository(),
                private readonly preferences: PreferenceService = new PreferenceService(),
                private readonly branding: OrganizationBrandingService = new OrganizationBrandingService()) {}

    /** The context of the user of [jwt] (the identity of the request: its role is the effective one), with the names a person reads in [language]. */
    async contextOf(jwt: JWTObject, language: Language = defaultLanguage()): Promise<SessionContext> {
        const config = ConfigManager.getInstance().getConfig();
        const permissions = getPermissionService();
        const roleCode = String(jwt.role ?? "");
        const organizationId = typeof jwt.org === "string" && jwt.org !== "" ? jwt.org : null;
        // Roles per company: the role and its permissions are the company's version of it
        const role = await permissions.roleOf(roleCode, organizationId);
        const granted = await permissions.permissionsOf(roleCode, organizationId);
        const roleText = role === null ? null : roleTextIn(role, language);
        const userId = String(jwt.id);
        const account: any = await this.users.findById(userId, true);

        const summary = organizationId === null ? null : await organizationSummaryOf(organizationId);
        // 2.1p: the kind comes from the one place every route uses (OrganizationKinds); the agency access only for its team inside a workspace
        // (with the agency shape off every company is standard: no query, like before 2.1p)
        const kind = organizationId === null || !agencyEnabled() ? null : await kindOf(String(jwt.id), organizationId);
        const agencyAccess = organizationId === null ? null : await agencyTeamAccessOf(String(jwt.id), organizationId);
        const organization = organizationId === null ? null : {
            id: organizationId,
            name: summary?.name ?? null,
            role: String(jwt.org_role ?? roleCode),
            closes_at: summary?.closesAt ? summary.closesAt.toISOString() : null,
            kind: kind?.kind ?? "standard",
        };
        // Single mode has no companies: no rule is asked
        const denied = isMultiTenant() ? await creationDeniedFor(userId, String(jwt.platform_role ?? jwt.role ?? "")) : "not_allowed";
        const pending = isMultiTenant() && account ? await pendingInvitationCount({ ...account, id: userId }) : 0;

        const claim = supportOfToken(jwt);
        const support = claim !== null && organizationId !== null ? await supportAccessService().contextOf(claim, organizationId) : null;

        return {
            user: {
                id: userId,
                email: String(account?.email ?? jwt.email ?? ""),
                name: [account?.first_name, account?.last_name].filter(part => typeof part === "string" && part.trim() !== "").join(" ").trim(),
            },
            role: { code: roleCode, name: roleText?.name ?? null, description: roleText?.description ?? null, level: await permissions.levelOf(roleCode, organizationId),
                    system_key: role?.systemKey ?? null },
            organization,
            agency_access: agencyAccess,
            branding: organizationId === null ? null : await this.branding.appliedOf(organizationId),
            support,
            can_create_organization: denied === null,
            create_organization_denied: denied === null ? null : denied === "limit" ? "organization_limit" : "creation_not_allowed",
            pending_invitations: pending,
            permissions: granted.filter(permission => !isUiKey(permission.key)),
            ui: granted.filter(permission => isUiKey(permission.key)).map(permission => permission.key),
            modules: moduleRegistry.list().filter(definition => moduleRegistry.isActive(definition.name)).map(definition => definition.name).sort(),
            tenancy: isMultiTenant() ? "multi" : "single",
            preferences: await this.preferencesOf(userId, pickLanguage(account?.language)),
            sessions: { max_per_user: config.AUTH.SESSIONS.MAX_PER_USER, on_limit: config.AUTH.SESSIONS.ON_LIMIT },
            plan_intent: moduleRegistry.isActive("billing") ? await new PlanIntentService().ofSession(userId, organizationId ?? userId, language) : null,
            // The super admin runs the platform and writes those texts: they are not asked to accept their own terms
            consents_missing: role?.systemKey === "super_admin" ? [] : await this.consentsMissingOf(userId, config.PRIVACY.REQUIRED_CONSENTS),
            newsletter: role?.systemKey === "super_admin" || !newsletterOn(config) || !moduleRegistry.isActive("email") ? null
                : await newsStateOf({ id: userId, email_status: account?.email_status }),
        };
    }

    /** The [required] consents the account has not accepted at their current version (no query when nothing is required). */
    private async consentsMissingOf(userId: string, required: RequiredConsent[]): Promise<RequiredConsent[]> {
        if (required.length === 0) return [];
        return missingForAccount(required, await new ConsentRepository().activeForUser(userId));
    }

    /**
     * The locale and the theme of the user: its preferences when the module preferences is on, else the theme of the system and
     * [accountLanguage]. The locale is always an active language: the one its emails and notices come in.
     */
    private async preferencesOf(userId: string, accountLanguage: Language): Promise<{ locale: string; theme: string }> {
        if (!moduleRegistry.isActive("preferences")) return { locale: accountLanguage, theme: "system" };
        const all = await this.preferences.getAll(userId);
        return {
            locale: pickLanguage(all.language, accountLanguage),
            theme: typeof all.theme === "string" ? all.theme : "system",
        };
    }
}
