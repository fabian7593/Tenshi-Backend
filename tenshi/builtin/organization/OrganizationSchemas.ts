import { namedSchema } from "@TenshiJS/openapi/NamedSchemas";
import { ROLE_IN_LANGUAGE } from "@TenshiJS/i18n/TranslationSchemas";

/*
    The contract of the answers of the organizations (B6): every field of what the routes answer, with its type, so a client
    can generate its types from openapi.json instead of reading an example. The tests of ContractResponses check real answers
    against these schemas. A date is an ISO 8601 text, or null.
*/

const text = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const maybeText = (description?: string) => ({ type: ["string", "null"], ...(description ? { description } : {}) });
const date = (description?: string) => ({ type: "string", format: "date-time", ...(description ? { description } : {}) });
const maybeDate = (description?: string) => ({ type: ["string", "null"], format: "date-time", ...(description ? { description } : {}) });

const ORGANIZATION_FIELDS = {
    id: text("The id of the organization (the org claim of the tokens)"),
    name: text(),
    status: { type: "string", enum: ["active", "suspended", "closed"], description: "suspended: the platform stopped it (nobody can enter, billing is paused) until it is reactivated" },
    created_by: maybeText("The user that created it (its first owner)"),
    closed_date: maybeDate(),
    closing_at: maybeDate("The last paid day when a closing is scheduled; null: none"),
    suspended_at: maybeDate("When the platform suspended it; null: it is not suspended"),
    suspended_reason: maybeText("Why the platform suspended it; null: it is not suspended (hidden from people who are not the platform or the owner)"),
    created_date: date(),
    updated_date: date(),
};

/** An organization (create, rename and close answer it; the platform list adds numbers, see OrganizationListRow). */
export const ORGANIZATION = namedSchema("OrganizationDetail", {
    type: "object",
    required: ["id", "name", "status", "created_by", "closed_date", "closing_at", "suspended_at", "suspended_reason", "created_date", "updated_date"],
    properties: ORGANIZATION_FIELDS,
});

/** A row of GET /organization/get_all: the organization and its numbers (grouped queries per page). */
export const ORGANIZATION_LIST_ROW = namedSchema("OrganizationListRow", {
    type: "object",
    required: ["id", "name", "status", "created_by", "closed_date", "closing_at", "suspended_at", "suspended_reason", "created_date", "updated_date",
               "members_count", "plan_code", "plan_name", "covered_by_agency", "subscription_status", "seats", "owner", "owners_count", "kind", "agency", "paused"],
    properties: {
        ...ORGANIZATION_FIELDS,
        members_count: { type: "integer", description: "Active members" },
        plan_code: maybeText("The plan it is on (the default plan when it has no subscription; the plan of its agency when covered_by_agency is true)"),
        plan_name: maybeText(),
        covered_by_agency: { type: "boolean", description: "2.1w: true for a client workspace its agency pays for: the plan and the seats are the ones of the agency and subscription_status is null" },
        subscription_status: { type: ["string", "null"], enum: ["trialing", "active", "past_due", null], description: "null: no current subscription" },
        seats: { type: ["integer", "null"], description: "2.1r: the seats of its subscription (bought on a plan per seat, or given with a complimentary one): how many people fit. null: the limit members of the plan applies" },
        credit_balance: { type: ["integer", "null"], description: "Credits left; only present when the credits module is on (null: it never had a wallet)" },
        owner: {
            type: ["object", "null"], required: ["id", "name", "email"],
            description: "2.1p: the oldest active owner (null: none, like a client workspace its agency still owns)",
            properties: { id: text(), name: text("First and last name of the account (empty when it has none)"), email: text() },
        },
        owners_count: { type: "integer", description: "2.1p: its active owners" },
        kind: { type: "string", enum: ["standard", "agency", "client"],
                description: "2.1p: agency (owns client workspaces or its plan allows them), client (a workspace its agency still owns), standard. GET /organization/get " +
                    "answers the platform what it really is and anybody else what they see in GET /me/organizations" },
        agency: { type: ["object", "null"], required: ["id", "name"], properties: { id: text(), name: text() }, description: "2.1p: the agency of a client workspace (kind client); null otherwise" },
        paused: { type: "boolean", description: "2.1p: a paused client workspace (nobody enters it)" },
    },
});

/** A member of any company, for the platform console (GET /organization/console/:id/members). */
export const CONSOLE_MEMBER = namedSchema("ConsoleMember", {
    type: "object",
    required: ["id", "user_id", "first_name", "last_name", "email", "role_code", "role_name", "status", "suspended_reason", "joined_at"],
    properties: {
        id: { type: "integer", description: "The id of the membership" },
        user_id: text(),
        first_name: maybeText("From the account; null when it no longer exists"),
        last_name: maybeText("From the account; null when it no longer exists"),
        email: maybeText("From the account; null when it no longer exists"),
        role_code: text(),
        role_name: maybeText(`The name of the role as that company sees it; null when the role no longer exists. ${ROLE_IN_LANGUAGE}`),
        status: { type: "string", enum: ["active", "suspended", "removed"] },
        suspended_reason: { type: ["string", "null"], enum: ["plan_limit", null], description: "plan_limit: the plan of the company shrank; null: a person suspended it, or it is not suspended" },
        joined_at: date("When the membership was made"),
    },
});

/** A row of GET /me/organizations. */
export const MY_ORGANIZATION = namedSchema("MyOrganization", {
    type: "object",
    required: ["organization_id", "name", "role_code", "role_name", "last_used_at", "current", "status", "suspended_reason", "kind", "agency", "paused", "on_hold"],
    properties: {
        organization_id: text(),
        status: { type: "string", enum: ["active", "suspended"], description: "suspended: the platform stopped the company; it is listed so the person knows why they cannot enter, but switching into it answers 403 organization_suspended" },
        suspended_reason: maybeText("Why it is suspended; only the owner of the company is told (null for everyone else and when it is not suspended)"),
        name: text(),
        role_code: text("Its role in that organization"),
        role_name: maybeText(`The name of that role, as that organization sees it (its own roles included); null when the role no longer exists. Show this, never the code. ${ROLE_IN_LANGUAGE}`),
        last_used_at: maybeDate(),
        current: { type: "boolean", description: "true: the organization of the token" },
        kind: { type: "string", enum: ["standard", "agency", "client"],
                description: "2.1p, the same kind GET /me/context shows. agency: it owns a client workspace (not handed over nor closed) or its plan allows them: " +
                    "the web then calls GET /me/client_workspaces; client: a workspace its agency still owns, for a person who enters it through the agency; " +
                    "standard: everything else (a workspace that was handed over, and a workspace for its own people: they never learn there is an agency)" },
        agency: { type: ["object", "null"], required: ["id", "name"], properties: { id: text(), name: text() },
                  description: "The agency of a client workspace (only with kind client); null otherwise" },
        paused: { type: "boolean", description: "2.1p: a paused client workspace: it is listed, but switching into it answers 409 workspace_paused" },
        on_hold: { type: "boolean", description: "The company suspended this person: listed only with ?on_hold=true (always false without it), and switching into it answers 403 not_member" },
    },
});

/** A member of the active organization. */
export const ORGANIZATION_MEMBER = namedSchema("OrganizationMember", {
    type: "object",
    required: ["id", "organization_id", "user_id", "first_name", "last_name", "email", "role_code", "status", "suspended_reason", "added_by", "last_used_at", "created_date", "updated_date"],
    properties: {
        id: { type: "integer" },
        organization_id: text(),
        user_id: text(),
        first_name: maybeText("From the account (users); null when the account no longer exists"),
        last_name: maybeText("From the account (users); null when the account no longer exists"),
        email: maybeText("From the account (users); null when the account no longer exists"),
        role_code: text(),
        status: { type: "string", enum: ["active", "suspended", "removed"] },
        suspended_reason: { type: ["string", "null"], enum: ["plan_limit", null],
                            description: "2.1p: plan_limit = the plan of the company shrank (it comes back by itself when the plan grows); null = a person suspended it, or it is not suspended" },
        added_by: maybeText(),
        last_used_at: maybeDate(),
        created_date: date(),
        updated_date: date(),
    },
});

const INVITATION_FIELDS = {
    id: { type: "integer" },
    organization_id: text(),
    email: text(),
    role_code: text(),
    status: { type: "string", enum: ["pending", "accepted", "expired", "canceled"], description: "expired is worked out from expires_at" },
    expires_at: date(),
    can_resend: { type: "boolean", description: "true for a pending or expired invitation (an accepted or canceled one cannot be sent again)" },
    resend_count: { type: "integer" },
    last_sent_at: maybeDate(),
    invited_by: maybeText(),
    accepted_by: maybeText(),
    accepted_date: maybeDate(),
    revoked_date: maybeDate(),
    created_date: date(),
};
const INVITATION_REQUIRED = Object.keys(INVITATION_FIELDS);

/** An invitation of the active organization. */
export const ORGANIZATION_INVITATION = namedSchema("OrganizationInvitation", {
    type: "object", required: [...INVITATION_REQUIRED, "invited_by_name"],
    properties: { ...INVITATION_FIELDS, invited_by_name: maybeText("First and last name of who invited; null when nobody did or the account no longer exists (only in get and get_all)") },
});

/** What creating or resending an invitation answers: the invitation, the token and the link (only now). */
export const INVITATION_DELIVERY = namedSchema("OrganizationInvitationDelivery", {
    type: "object",
    required: [...INVITATION_REQUIRED, "token", "accept_url", "email_sent"],
    properties: {
        ...INVITATION_FIELDS,
        token: text("Shown only now: it is stored as a hash"),
        accept_url: text("The link to accept it, for the person that invites to share"),
        email_sent: { type: "boolean", description: "false when send_email was false or the email could not be sent" },
    },
});

/** What accepting an invitation answers: the membership. */
export const INVITATION_ACCEPTED = namedSchema("OrganizationInvitationAccepted", {
    type: "object",
    required: ["organization_id", "role_code"],
    properties: { organization_id: text(), role_code: text() },
});

/** POST /public/invitation: what a link says before joining. */
export const INVITATION_PREVIEW = namedSchema("OrganizationInvitationPreview", {
    type: "object",
    required: ["id", "organization_name", "agency_name", "role_name", "email_hint", "status", "expires_at"],
    properties: {
        id: { type: "integer", description: "The same id as in GET /me/invitations" },
        organization_name: text("The company the person joins"),
        agency_name: maybeText("The agency that manages it, when it is a client workspace"),
        role_name: maybeText(ROLE_IN_LANGUAGE),
        email_hint: text("The invited email with its name hidden (n***@example.com)"),
        status: { type: "string", enum: ["pending", "accepted", "expired", "canceled"] },
        expires_at: date(),
    },
});

/** One invitation waiting for the account (GET /me/invitations): the names a person needs to decide, never the token. */
export const MY_INVITATION = namedSchema("MyInvitation", {
    type: "object",
    required: ["id", "organization_id", "organization_name", "role_code", "role_name", "invited_by_name", "expires_at"],
    properties: {
        id: { type: "integer", description: "Accept it with POST /me/invitations/{id}/accept" },
        organization_id: text(),
        organization_name: text(),
        role_code: text("The role it gives in that organization"),
        role_name: maybeText(ROLE_IN_LANGUAGE),
        invited_by_name: maybeText("The name of who invited (its email when the account has no name)"),
        expires_at: date(),
    },
});

/** What closing an organization answers. */
export const CLOSE_RESULT = namedSchema("OrganizationCloseResult", {
    type: "object", required: ["id", "status", "closes_at", "sessions_ended", "credits_lost"],
    properties: {
        id: text(),
        status: { type: "string", enum: ["closed", "closing_scheduled"] },
        closes_at: maybeDate("The last paid day when the closing is scheduled"),
        sessions_ended: { type: "integer" },
        credits_lost: { type: "integer" },
    },
});

/** GET /organization/close_preview. */
export const CLOSE_PREVIEW = namedSchema("OrganizationClosePreview", {
    type: "object",
    required: ["organization_id", "closing", "reason", "closes_at", "paid_until", "recurring_charge_active", "credits_lost", "members_losing_access",
               "plan_code", "subscription_status", "already_scheduled"],
    properties: {
        organization_id: text(),
        closing: { type: "string", enum: ["now", "at_period_end"] },
        reason: { type: "string", enum: ["paid_period", "prepaid", "assigned", "free_plan", "trial", "past_due", "lifetime", "period_over", "already_scheduled"] },
        closes_at: maybeDate(),
        paid_until: maybeDate(),
        recurring_charge_active: { type: "boolean" },
        credits_lost: { type: ["integer", "null"], description: "null when the credits module is off" },
        members_losing_access: { type: "integer" },
        plan_code: maybeText(),
        subscription_status: maybeText(),
        already_scheduled: { type: "boolean" },
    },
});

/** What leaving an organization answers. */
export const LEAVE_RESULT = namedSchema("OrganizationLeaveResult", {
    type: "object", required: ["organization_id", "left"],
    properties: { organization_id: text(), left: { type: "boolean", enum: [true] } },
});

/** What undoing a scheduled closing answers. */
export const CLOSE_UNDO = namedSchema("OrganizationCloseUndo", {
    type: "object", required: ["id", "status", "subscription_resumed"],
    properties: { id: text(), status: { type: "string", enum: ["active"] }, subscription_resumed: { type: "boolean" } },
});

/** A role of the active organization (GET /organization_role/get_all, get and every change answer it). */
export const COMPANY_ROLE = namedSchema("OrganizationRole", {
    type: "object",
    required: ["code", "name", "description", "level", "kind", "based_on", "based_on_name", "assignable", "editable", "in_effect", "permission_count", "members_count"],
    properties: {
        code: text(),
        name: text(ROLE_IN_LANGUAGE),
        description: maybeText(ROLE_IN_LANGUAGE),
        level: { type: "integer" },
        kind: { type: "string", enum: ["template", "customized", "own"], description: "template: the platform's; customized: the company's copy of a template; own: made by the company" },
        based_on: maybeText("The template a copy comes from"),
        based_on_name: maybeText("The name of that template, in the language of the request; null for a role that is not a copy"),
        assignable: { type: "boolean", description: "The company can give it to members and in invitations" },
        editable: { type: "boolean", description: "The caller may edit it (switch on, and the role is below the caller's level)" },
        in_effect: { type: "boolean", description: "false: the switch TENANCY.ORG_CUSTOM_ROLES is off and the members work with the template" },
        permission_count: { type: "integer" },
        members_count: { type: "integer" },
        permissions: {
            type: "array", description: "Only in GET /organization_role/get",
            items: { type: "object", required: ["key", "scope"], properties: { key: text(), scope: { type: "string", enum: ["own", "all"] } } },
        },
    },
});

/** What deleting a role of the company answers. */
export const COMPANY_ROLE_DELETED = namedSchema("OrganizationRoleDeleted", {
    type: "object", required: ["code"], properties: { code: text() },
});

/** What suspending a company answers. */
export const SUSPEND_RESULT = namedSchema("OrganizationSuspendResult", {
    type: "object", required: ["id", "status", "suspended_at", "suspended_reason", "sessions_ended", "billing_paused"],
    properties: {
        id: text(), status: { type: "string", enum: ["suspended"] }, suspended_at: date(), suspended_reason: text(),
        sessions_ended: { type: "integer", description: "The sessions of the company that ended (every member's)" },
        billing_paused: { type: "boolean", description: "true when a subscription was paused (false: billing is off or the company has none)" },
    },
});

/** What reactivating a company answers. */
export const REACTIVATE_RESULT = namedSchema("OrganizationReactivateResult", {
    type: "object", required: ["id", "status", "billing_resumed", "days_given_back"],
    properties: {
        id: text(), status: { type: "string", enum: ["active"] },
        billing_resumed: { type: "boolean", description: "true when a paused subscription runs again" },
        days_given_back: { type: "number", description: "The days the paid period moved forward (the time it was suspended); 0 without billing" },
    },
});

const SUPPORT_MODE = { type: "string", enum: ["read", "write"], description: "read: only reading answers; write: everything except handing the company over and closing it" };

/** What starting a support visit answers: tokens like POST /me/organization, and what the visit is. */
export const SUPPORT_SESSION = namedSchema("OrganizationSupportSession", {
    type: "object", required: ["access_token", "refresh_token", "screens_access", "organization_id", "organization_role", "support"],
    properties: {
        access_token: text(), refresh_token: text(),
        screens_access: { type: ["array", "null"], items: text(), description: "The screens of the owner role (the visit has the permissions of the owner)" },
        organization_id: text(), organization_role: text("The role the visit works with: the owner's"),
        support: {
            type: "object", required: ["visit_id", "mode", "reason", "until"],
            properties: { visit_id: text(), mode: SUPPORT_MODE, reason: text(), until: date("When the visit ends (TENANCY.SUPPORT_SESSION_MINUTES)") },
        },
    },
});

/** A support visit to the active company (GET /organization/support_visits). */
export const SUPPORT_VISIT = namedSchema("OrganizationSupportVisit", {
    type: "object", required: ["id", "organization_id", "user_name", "reason", "mode", "started_at", "ends_at", "ended_at"],
    properties: {
        id: text(), organization_id: text(),
        user_name: maybeText("The name (never the email) of who entered; null when the account has no name"),
        reason: text(), mode: SUPPORT_MODE, started_at: date(),
        ends_at: date("When the visit was to end"),
        ended_at: maybeDate("When it ended (by hand, by its time, or because the company was suspended or closed); null while it is open"),
    },
});

const APPLIED_FIELDS = {
    display_name: text("The name the company shows: its display name, or its name"),
    logo_url: maybeText("The address of the logo (relative to the API: GET it with no token); null: no logo"),
    accent_color: maybeText("#rrggbb; null: the color of the SaaS"),
    hide_powered_by: { type: "boolean", description: "true: hide the brand of the SaaS (white label only)" },
};

/** The branding that applies (what GET /me/context branding and the public read answer). */
export const BRANDING_APPLIED = namedSchema("OrganizationBrandingApplied", {
    type: "object", required: ["display_name", "logo_url", "accent_color", "hide_powered_by"], properties: APPLIED_FIELDS,
});

/** GET /public/branding/by-domain: the same, plus the slug and the id of the company. */
export const BRANDING_BY_DOMAIN = namedSchema("OrganizationBrandingByDomain", {
    type: "object", required: ["display_name", "logo_url", "accent_color", "hide_powered_by", "slug", "organization_id"],
    properties: {
        ...APPLIED_FIELDS, slug: maybeText("The slug of the company (its sign-in page on the main domain is /o/{slug}/sign-in)"),
        organization_id: text("The id of the company, for the server of the front end (it filters the companies of the person); do not print it in a public page"),
    },
});

/** GET /public/tls/allowed: only its 200 says yes. */
export const TLS_ALLOWED = namedSchema("TlsAllowed", {
    type: "object", required: ["allowed"], properties: { allowed: { type: "boolean", description: "Always true: a domain that may not is a 404" } },
});

const BRANDING_FEATURES = {
    type: "object", required: ["branding", "white_label", "custom_domain"],
    properties: {
        branding: { type: "boolean", description: "The plan of the company includes the feature branding (without the module billing: true)" },
        white_label: { type: "boolean", description: "The plan of the company includes the feature white_label (without the module billing: true)" },
        custom_domain: { type: "boolean", description: "The plan of the company includes the feature custom_domain (without the module billing: true)" },
    },
};

/** The custom domain of a company (a block of the branding). */
export const CUSTOM_DOMAIN = namedSchema("OrganizationCustomDomain", {
    type: "object", required: ["enabled", "included", "domain", "status", "applied", "url", "target", "records", "verified_at", "checked_at", "failed_checks"],
    properties: {
        enabled: { type: "boolean", description: "The app offers custom domains (TENANCY.CUSTOM_DOMAINS): show the form only then" },
        included: { type: "boolean", description: "The plan of the company includes it (white_label and custom_domain); false: offer a change of plan" },
        domain: maybeText("app.acme.com (lower case, Punycode); null: none. It is kept when the plan or the switch stop applying it"),
        status: {
            type: ["string", "null"], enum: ["pending", "verified", "failed", null],
            description: "pending: waiting for its TXT record; verified: proved; failed: it was proved and the TXT record has been missing for 3 days in a row, so it stopped working",
        },
        applied: { type: "boolean", description: "The domain opens the app now: verified, and the switch, the plan and the company allow it" },
        url: maybeText("https://{domain} while it applies; null otherwise"),
        target: maybeText("The name the CNAME points to (TENANCY.CUSTOM_DOMAIN_TARGET); null with the switch off"),
        records: {
            type: "array", description: "The two DNS records to create where the domain is managed (empty without a domain)",
            items: {
                type: "object", required: ["type", "name", "value"],
                properties: { type: { type: "string", enum: ["CNAME", "TXT"] }, name: text("The full name of the record"), value: text() },
            },
        },
        verified_at: maybeDate("When it was proved"),
        checked_at: maybeDate("The last check"),
        failed_checks: { type: "integer", description: "How many daily checks in a row did not find the TXT record (3: failed)" },
    },
});

const RECORD_CHECK = (description: string) => ({
    type: "object", required: ["result", "name", "expected", "found"], description,
    properties: {
        result: { type: "string", enum: ["ok", "missing", "different", "unavailable"], description: "missing: there is no such record; different: it has another value (see found); unavailable: the DNS did not answer, try again" },
        name: text("The full name of the record"), expected: text("The value it must have"),
        found: { type: "array", items: text(), description: "The values it has now (5 at most)" },
    },
});

/** POST /organization/branding/domain/verify: what the DNS says now. */
export const DOMAIN_VERIFICATION = namedSchema("OrganizationDomainVerification", {
    type: "object", required: ["verified", "custom_domain", "check"],
    properties: {
        verified: { type: "boolean", description: "The TXT record has the value: the domain is proved" },
        custom_domain: CUSTOM_DOMAIN,
        check: {
            type: "object", required: ["txt", "cname"],
            properties: {
                txt: RECORD_CHECK("The proof: it decides"),
                cname: RECORD_CHECK("Where the visits go: it only informs (a proxy hides it, and the domain still works)"),
            },
        },
    },
});

/** GET and PUT /organization/branding, and the logo routes: what the company saved, what applies now and the limits. */
export const ORGANIZATION_BRANDING = namedSchema("OrganizationBranding", {
    type: "object",
    required: ["mode", "level", "applied", "plan", "plan_name", "features", "name", "display_name", "accent_color", "hide_powered_by", "slug", "logo", "on_accent", "custom_domain", "limits", "logo_uploads_available"],
    properties: {
        mode: { type: "string", enum: ["basic", "white_label"], description: "TENANCY.ORG_BRANDING (the routes answer 404 branding_off when it is off)" },
        level: { type: "string", enum: ["none", "basic", "white_label"], description: "What applies to this company now: the switch and its plan together. none: the plan does not include the feature (what it saved is kept, not applied)" },
        applied: { type: "boolean", description: "level is not none" },
        plan: maybeText("The plan of the company (null without the module billing)"),
        plan_name: maybeText("The name of that plan in the language of the person: show this, never the code (null without the module billing)"),
        features: BRANDING_FEATURES,
        name: text("The name of the company"),
        display_name: maybeText("The name it shows when it differs from its name"),
        accent_color: maybeText("#rrggbb; it passed the contrast check when it was saved"),
        hide_powered_by: { type: "boolean", description: "Hide the brand of the SaaS (it applies with the level white_label)" },
        slug: maybeText("The address of its sign-in page, /o/{slug}/sign-in (it applies with the level white_label)"),
        logo: {
            type: ["object", "null"], required: ["url", "content_type", "width", "height"],
            properties: { url: text("Relative to the API, public"), content_type: text(), width: { type: "integer" }, height: { type: "integer" } },
        },
        on_accent: {
            type: ["object", "null"], required: ["color", "ratio"],
            description: "The text color on the accent (black or white, the higher contrast, like ON_ACCENT auto) and its ratio",
            properties: { color: text(), ratio: { type: "number" } },
        },
        custom_domain: CUSTOM_DOMAIN,
        limits: {
            type: "object", required: ["logo", "slug", "accent"],
            properties: {
                logo: {
                    type: "object", required: ["max_bytes", "min_pixels", "max_pixels", "content_types"],
                    properties: { max_bytes: { type: "integer" }, min_pixels: { type: "integer" }, max_pixels: { type: "integer" }, content_types: { type: "array", items: text() } },
                },
                slug: {
                    type: "object", required: ["min_length", "max_length", "wait_days"],
                    properties: { min_length: { type: "integer" }, max_length: { type: "integer" }, wait_days: { type: "integer", description: "How many days another company waits before it takes a slug this company gave up" } },
                },
                accent: {
                    type: "object", required: ["min_contrast", "on_accent_min_contrast", "light_background", "dark_background"],
                    properties: {
                        min_contrast: { type: "number", description: "WCAG 2.x ratio the accent needs against each background (3: non-text, AA)" },
                        on_accent_min_contrast: { type: "number", description: "WCAG 2.x ratio of the text on the accent (4.5: normal text, AA)" },
                        light_background: text(), dark_background: text(),
                    },
                },
            },
        },
        logo_uploads_available: { type: "boolean", description: "The module uploads is on, so the logo can be set" },
    },
});
