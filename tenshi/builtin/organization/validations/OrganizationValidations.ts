import { Request } from "@TenshiJS/modules/index";
import { ROLE_CODE } from "@TenshiJS/builtin/role/validations/RoleValidations";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { invalidFactory } from "@TenshiJS/errors/FieldErrors";
import { ConstRegex } from "@TenshiJS/consts/Const";
import { getMessage, getRegex } from "@TenshiJS/utils/jsonUtils";
import { toRegExp } from "@TenshiJS/objects/RegexObject";
import { normalizeEmail } from "@TenshiJS/helpers/CredentialRules";

/*
    The rules and the bodies of the routes of the organizations (multi-tenant). A mistake
    or a rule that says no throws OrganizationRuleError with a message written for the client; the
    controllers answer it with its status (see answerOrganizationError.ts).
*/

export type OrganizationRuleCode =
    | "invalid"               // 400: the request has to change
    | "not_found"             // 404: also a row of another organization (never says that it exists)
    | "not_member"            // 403: no active membership in that organization
    | "already_member"        // 409
    | "already_invited"       // 409: that email has an invitation of the company that can still be accepted
    | "organization_closed"   // 409
    | "organization_suspended" // 403: the company is suspended by the platform (switching into it)
    | "invitation_organization_suspended" // 409 (data.reason organization_suspended): the invitation is for a company that is suspended
    | "already_suspended"     // 409: the company is suspended already
    | "not_suspended"         // 409: the company is not suspended
    | "not_in_support"        // 409: the session is not a support visit, so there is none to end
    | "invitation_used"       // 409
    | "invitation_expired"    // 409
    | "invitation_revoked"    // 409
    | "invitation_email"      // 403: the invitation is for another email
    | "resend_limit"          // 409: the invitation was already sent again as many times as allowed
    | "closing_scheduled"     // 409: the organization is already set to close at the end of its paid period
    | "closing_not_scheduled" // 409: there is no scheduled closing to undo
    | "creation_not_allowed"  // 403: this account may not create companies (the platform role lacks organization.create, or TENANCY.USERS_CAN_CREATE_ORGANIZATIONS is off)
    | "organization_limit"    // 409: the account owns TENANCY.MAX_OWNED_ORGANIZATIONS companies already
    | "custom_roles_disabled" // 409: TENANCY.ORG_CUSTOM_ROLES is off
    | "not_customized"        // 409: the role has no copy of the company to reset
    | "roles_limit"           // 409: the company has the most roles of its own already
    | "seats_limit"           // 402: the plan limit "members" (active members + pending invitations) is reached
    | "branding_off"          // 404: TENANCY.ORG_BRANDING is off, so the branding routes do not exist
    | "white_label_off"       // 404: the change is of white label and TENANCY.ORG_BRANDING is not white_label
    | "uploads_off"           // 404: the logo comes from an upload and the module uploads is off
    | "feature_not_in_plan"   // 402: the plan of the company does not include the feature (branding or white_label)
    | "low_contrast"          // 400: the accent color does not reach the contrast of WCAG AA (data.details says which theme)
    | "slug_taken"            // 409: another company has that slug
    | "slug_retired"          // 409: another company gave that slug up not long ago and it waits (data.available_at)
    | "custom_domains_off"    // 404: TENANCY.CUSTOM_DOMAINS is off, so the routes of the custom domain do not exist
    | "domain_taken"          // 409: another company has that domain (data.records: how to prove it is yours, when nobody proved it yet)
    | "domain_not_set"        // 409: there is no custom domain to verify
    | "sub_accounts_off"      // 404: TENANCY.SUB_ACCOUNTS is off, so the routes of the agencies do not exist
    | "client_workspaces_limit" // 402: the plan of the agency has no free "client_workspaces" (data: limit, used, plan, upgrade_available)
    | "agency_member"         // 409: the person belongs to the agency that owns this workspace: they enter through it, never as a member of it
    | "client_not_transferred" // 409: the workspace was not handed over, so the client has nothing to decide
    | "client_already_transferred" // 409: the workspace was handed over already
    | "workspace_paused"      // 409 (2.1p): the client workspace is paused: nobody enters it until it is resumed (or it is paused already)
    | "workspace_not_paused"  // 409 (2.1p): the client workspace is not paused, so there is nothing to resume

/** A rule of the organizations that refuses the request. The message is safe to show. */
export class OrganizationRuleError extends RuleError<OrganizationRuleCode> {}

/** A validation error: [message] is English, for developers; the stable code of the field goes in data.errors. */
const invalid = invalidFactory(message => new OrganizationRuleError("invalid", message));

/** A rule error whose text is a key of messages.json (English, for developers); the stable code is [code] (data.reason). */
export function organizationRule(code: OrganizationRuleCode, key: string): OrganizationRuleError {
    return new OrganizationRuleError(code, getMessage(key), key);
}

/** A UUID (the id of an organization or a user). */
export const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;


/** The name of an organization: 1 to 150 characters. */
export function parseOrganizationName(value: unknown): string {
    if (typeof value !== "string" || value.trim() === "") throw invalid("name", "required", "name is required (1 to 150 characters)");
    if (value.trim().length > 150) throw invalid("name", "too_long", "name is required (1 to 150 characters)", { max: 150 });
    return value.trim();
}

/** The reason of a suspension or of a support visit: 3 to 500 characters, trimmed. */
export function parseReason(value: unknown): string {
    const reason = typeof value === "string" ? value.trim() : "";
    if (reason === "") throw invalid("reason", "required", "reason is required (3 to 500 characters)");
    if (reason.length < 3) throw invalid("reason", "too_short", "reason is required (3 to 500 characters)", { min: 3 });
    if (reason.length > 500) throw invalid("reason", "too_long", "reason is required (3 to 500 characters)", { max: 500 });
    return reason;
}

/** A role code of a body, in the field [field] (optional: null when it is not sent). */
function optionalRoleCode(value: unknown, field: string = "role_code"): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string" || !ROLE_CODE.test(value.trim())) {
        throw invalid(field, "format", `${field} must be the code of a role of GET /roles`);
    }
    return value.trim();
}

/**
 * An email of a body: it must follow EMAIL_REGEX (the same rule as the register) and it is returned in
 * lower case (the members and the invitations compare the whole email in lower case).
 */
function emailOf(value: unknown): string {
    const email = typeof value === "string" ? normalizeEmail(value) : "";
    if (email === "") throw invalid("email", "required", "email must be a valid email address");
    if (!toRegExp(getRegex(ConstRegex.EMAIL_REGEX)).test(email)) {
        throw invalid("email", "format", "email must be a valid email address");
    }
    return email.toLowerCase();
}

/** POST /organization_member/add: { user_id } or { email }, and an optional role_code. */
export function parseNewMember(body: { user_id?: unknown; email?: unknown; role_code?: unknown }): { userId: string | null; email: string | null; roleCode: string | null } {
    const userId = typeof body.user_id === "string" && UUID.test(body.user_id) ? body.user_id.toLowerCase() : null;
    const email = userId === null && body.email !== undefined ? emailOf(body.email) : null;
    if (userId === null && email === null) {
        throw invalid("email", "required", "Send the user to add: user_id (a UUID) or email");
    }
    return { userId, email, roleCode: optionalRoleCode(body.role_code) };
}

/** PUT /organization_member/edit: a new role_code and / or status (active or suspended). */
export function parseMemberChange(body: { role_code?: unknown; status?: unknown }): { roleCode: string | null; status: "active" | "suspended" | null } {
    const roleCode = optionalRoleCode(body.role_code);
    if (body.status !== undefined && body.status !== "active" && body.status !== "suspended") {
        throw invalid("status", "invalid", "status must be active or suspended (DELETE removes a member)");
    }
    const status = (body.status ?? null) as "active" | "suspended" | null;
    if (roleCode === null && status === null) {
        throw invalid("role_code", "required", "Send role_code, status or both");
    }
    return { roleCode, status };
}

/**
 * POST /organization_member/:id/transfer_ownership: { previous_owner_role? }, the role the owner keeps after handing the
 * organization over (null when it is not sent: MemberService chooses it).
 */
export function parseOwnershipTransfer(body: unknown): { previousOwnerRole: string | null } {
    return { previousOwnerRole: optionalRoleCode((body as any)?.previous_owner_role, "previous_owner_role") };
}

/** send_email of a body: true (default) = the server sends the email; false = only the link is made, to be shared. */
function sendEmailOf(value: unknown): boolean {
    if (value === undefined || value === null) return true;
    if (typeof value !== "boolean") throw invalid("send_email", "invalid", "send_email must be true (send the email) or false (only make the link)");
    return value;
}

/** POST /organization_invitation/add: { email, role_code?, send_email? }. */
export function parseInvitation(body: { email?: unknown; role_code?: unknown; send_email?: unknown }): { email: string; roleCode: string | null; sendEmail: boolean } {
    return { email: emailOf(body.email), roleCode: optionalRoleCode(body.role_code), sendEmail: sendEmailOf(body.send_email) };
}

/** POST /organization_invitation/:id/resend: { send_email? }. */
export function parseInvitationResend(body: { send_email?: unknown } | undefined): { sendEmail: boolean } {
    return { sendEmail: sendEmailOf(body?.send_email) };
}

/** POST /organization_invitation/accept: { token }. */
export function parseInvitationToken(body: { token?: unknown }): string {
    if (typeof body.token !== "string" || body.token.trim().length < 20 || body.token.trim().length > 200) {
        throw invalid("token", typeof body.token === "string" && body.token.trim() !== "" ? "invalid" : "required", "token is required (the one of the invitation)");
    }
    return body.token.trim();
}

/** POST /me/organization: { organization_id } (a UUID, or null to work without an organization). */
export function parseSwitchTarget(body: unknown): string | null {
    const value = (body as any)?.organization_id;
    if (value === null) return null;
    if (typeof value !== "string" || !UUID.test(value)) {
        throw invalid("organization_id", value === undefined ? "required" : "invalid", "organization_id is required: the id of one of GET /me/organizations, or null for none");
    }
    return value.toLowerCase();
}

/** The organization to leave: organization_id of the body, or null when it is not sent (then the active one). */
export function parseLeaveTarget(body: unknown): string | null {
    const value = (body as any)?.organization_id;
    if (value === undefined || value === null) return null;
    if (typeof value !== "string" || !UUID.test(value)) {
        throw invalid("organization_id", "invalid", "organization_id is the id of one of GET /me/organizations");
    }
    return value.toLowerCase();
}

/** The ?id= of a route of members or invitations (a positive whole number). */
export function rowIdOf(req: Request): number {
    const raw = String(req.query?.id ?? "");
    if (!/^[1-9]\d{0,9}$/.test(raw)) {
        throw invalid("id", raw === "" ? "required" : "invalid", "Send the id in the URL: ?id=");
    }
    return Number(raw);
}

/** The :id of a route of a member (a positive whole number). */
export function memberIdParam(req: Request): number {
    const raw = String(req.params?.id ?? "");
    if (!/^[1-9]\d{0,9}$/.test(raw)) {
        throw invalid("id", "invalid", "The id of the member is a positive whole number: /organization_member/<id>/transfer_ownership");
    }
    return Number(raw);
}

/** The :id of a route of an invitation (a positive whole number). */
export function invitationIdParam(req: Request): number {
    const raw = String(req.params?.id ?? "");
    if (!/^[1-9]\d{0,9}$/.test(raw)) {
        throw invalid("id", "invalid", "The id of the invitation is a positive whole number: /organization_invitation/<id>/resend, /me/invitations/<id>/accept");
    }
    return Number(raw);
}

/** The ?id= of a route of an organization (a UUID). */
export function organizationIdOf(req: Request): string {
    const raw = String(req.query?.id ?? "");
    if (!UUID.test(raw)) {
        throw invalid("id", raw === "" ? "required" : "invalid", "Send the id of the organization in the URL: ?id=");
    }
    return raw.toLowerCase();
}

/** The :id of a client workspace in a route of an agency (a UUID). */
export function clientIdParam(req: Request): string {
    const raw = String(req.params?.id ?? "");
    if (!UUID.test(raw)) throw invalid("id", "invalid", "The id of the client workspace is a UUID: /organization/clients/<id>/...");
    return raw.toLowerCase();
}

/** POST /organization/clients: { name }. */
export function parseClientCreate(body: unknown): { name: string } {
    return { name: parseOrganizationName((body as any)?.name) };
}

/** PUT /organization/agency_rules: { agency_role, client_role, scope? ("assigned" by default) }. */
export function parseAgencyRule(body: unknown): { agencyRole: string; clientRole: string; scope: "all" | "assigned" } {
    const data = (body ?? {}) as Record<string, unknown>;
    const agencyRole = optionalRoleCode(data.agency_role, "agency_role");
    if (agencyRole === null) throw invalid("agency_role", "required", "agency_role is the code of a role of the agency");
    const clientRole = optionalRoleCode(data.client_role, "client_role");
    if (clientRole === null) throw invalid("client_role", "required", "client_role is the code of the role the person gets inside the client workspaces");
    if (data.scope !== undefined && data.scope !== "all" && data.scope !== "assigned") {
        throw invalid("scope", "invalid", "scope is all (every client workspace) or assigned (only the ones the person is assigned to)");
    }
    return { agencyRole, clientRole, scope: (data.scope ?? "assigned") as "all" | "assigned" };
}

/** DELETE /organization/agency_rules?agency_role=: the role of the agency whose rule goes. */
export function agencyRoleOfQuery(req: Request): string {
    const role = optionalRoleCode(req.query?.agency_role, "agency_role");
    if (role === null) throw invalid("agency_role", "required", "Send the role in the URL: ?agency_role=");
    return role;
}

/** POST /organization/clients/:id/assignments and DELETE .../assignments: { user_id }. */
export function parseAssignment(body: unknown, query?: unknown): { userId: string } {
    const raw = (body as any)?.user_id ?? (query as any)?.user_id;
    if (typeof raw !== "string" || !UUID.test(raw)) throw invalid("user_id", raw === undefined ? "required" : "invalid", "user_id is the id (a UUID) of a person of the agency");
    return { userId: raw.toLowerCase() };
}

/**
 * POST /organization/clients/:id/transfer: { user_id } or { email } of the new owner (an active member of the workspace), and confirm, the
 * exact name of the workspace. Same way to name a person as POST /organization_member/add (see parseNewMember).
 */
export function parseClientTransfer(body: unknown): { userId: string | null; email: string | null; confirm: string } {
    const data = (body ?? {}) as Record<string, unknown>;
    const userId = typeof data.user_id === "string" && UUID.test(data.user_id) ? data.user_id.toLowerCase() : null;
    if (userId === null && data.user_id !== undefined && data.email === undefined) {
        throw invalid("user_id", "invalid", "user_id is the id (a UUID) of the person who becomes the owner");
    }
    const email = userId === null && data.email !== undefined ? emailOf(data.email) : null;
    if (userId === null && email === null) {
        throw invalid("email", "required", "Send the new owner: user_id (a UUID) or email, of an active member of the workspace");
    }
    if (typeof data.confirm !== "string" || data.confirm.trim() === "") throw invalid("confirm", "required", "confirm is the exact name of the workspace, written by the person who transfers it");
    return { userId, email, confirm: data.confirm };
}

/** PUT /organization/agency_access: { role_code }, the role the agency keeps as a collaborator. */
export function parseAgencyAccess(body: unknown): { roleCode: string } {
    const role = optionalRoleCode((body as any)?.role_code, "role_code");
    if (role === null) throw invalid("role_code", "required", "role_code is the role the agency keeps in this workspace");
    return { roleCode: role };
}
