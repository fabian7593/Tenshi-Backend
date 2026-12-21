import { namedSchema } from "@TenshiJS/openapi/NamedSchemas";
import { IN_LANGUAGE } from "@TenshiJS/i18n/TranslationSchemas";

/*
    The contract of the answers of the agency shape (2.1l.2): every field of what the routes of the agencies answer, with its type.
    The tests of ContractResponses check real answers against these schemas. A date is an ISO 8601 text, or null.
*/

const text = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const maybeText = (description?: string) => ({ type: ["string", "null"], ...(description ? { description } : {}) });
const date = (description?: string) => ({ type: "string", format: "date-time", ...(description ? { description } : {}) });
// 2.1p: a paused workspace and why
const paused = { type: "boolean", description: "true: paused (nobody enters it, it does not count against client_workspaces, its data stays). Resume it, hand it over or close it" };
const pausedReason = { type: ["string", "null"], enum: ["plan_limit", "manual", null],
                       description: "plan_limit: the plan of the agency shrank (it comes back by itself when the plan grows, the last paused first); manual: a person paused it; null: not paused" };

/** A client workspace of an agency. */
export const CLIENT_WORKSPACE = namedSchema("ClientWorkspace", {
    type: "object",
    required: ["id", "name", "status", "slug", "transferred", "collaborator_role", "paused", "paused_reason", "created_date"],
    properties: {
        id: text("The id of the workspace: it is a company of its own"),
        name: text(),
        status: { type: "string", enum: ["active", "suspended", "closed"] },
        slug: maybeText("The address of its sign-in page when white label is on"),
        transferred: { type: "boolean", description: "true: the agency handed the workspace over to its client; the agency has no access until the client decides" },
        collaborator_role: maybeText("The role the client left to the agency after the transfer; null: none"),
        paused, paused_reason: pausedReason,
        created_date: date(),
    },
});

/** One rule of the team access of an agency. */
export const AGENCY_RULE = namedSchema("AgencyRule", {
    type: "object",
    required: ["agency_role", "client_role", "scope", "updated_by", "updated_date"],
    properties: {
        agency_role: text("The role inside the agency this rule is for"),
        client_role: text("The role the person gets inside the client workspaces (never the owner)"),
        scope: { type: "string", enum: ["all", "assigned"], description: "all: every client workspace; assigned: only the ones the person is assigned to" },
        updated_by: maybeText("Who made or last changed the rule"),
        updated_date: date(),
    },
});

/** A person assigned to a client workspace. */
export const CLIENT_ASSIGNMENT = namedSchema("ClientAssignment", {
    type: "object",
    required: ["user_id", "first_name", "last_name", "email", "assigned_by", "created_date"],
    properties: {
        user_id: text(), first_name: maybeText(), last_name: maybeText(), email: maybeText(),
        assigned_by: maybeText("Who assigned the person"), created_date: date(),
    },
});

/** A person of the client who can become the owner of the workspace. */
export const POSSIBLE_OWNER = namedSchema("ClientPossibleOwner", {
    type: "object",
    required: ["user_id", "first_name", "last_name", "email"],
    properties: { user_id: text(), first_name: maybeText(), last_name: maybeText(), email: text() },
});

/** A row of the overview: one client workspace with its grouped numbers. */
export const OVERVIEW_ITEM = namedSchema("ClientOverviewItem", {
    type: "object",
    required: ["id", "name", "status", "transferred", "covered_by_agency", "members", "plan", "subscription_status", "paused", "paused_reason", "created_date"],
    properties: {
        id: text(), name: text(), status: { type: "string", enum: ["active", "suspended", "closed"] },
        transferred: { type: "boolean" },
        covered_by_agency: { type: "boolean", description: "true: the subscription of the agency pays for the workspace (TENANCY.SUB_ACCOUNT_BILLING = parent and not handed over)" },
        members: {
            type: "object", required: ["used", "limit"],
            description: "Its active members and the limit of members of its plan (null: no limit). It is the main usage: the limits are per workspace",
            properties: { used: { type: "integer" }, limit: { type: ["integer", "null"] } },
        },
        plan: { type: "object", required: ["code", "name"], properties: { code: maybeText(), name: maybeText(IN_LANGUAGE) } },
        subscription_status: { type: ["string", "null"], enum: ["trialing", "active", "past_due", null], description: "The own subscription of the workspace; null when the agency covers it or it has none" },
        paused, paused_reason: pausedReason,
        created_date: date(),
    },
});

/** GET /organization/clients/overview. */
export const CLIENT_OVERVIEW = namedSchema("ClientOverview", {
    type: "object",
    required: ["totals", "items"],
    properties: {
        totals: {
            type: "object", required: ["clients", "by_status", "paused", "members", "by_plan"],
            description: "Over every workspace of the agency, not only the page",
            properties: {
                clients: { type: "integer" },
                by_status: {
                    type: "object", required: ["active", "paused", "suspended", "closed"],
                    description: "Workspaces per state. Each one counts once, so the four numbers add up to clients",
                    properties: {
                        active: { type: "integer", description: "The ones that work: a paused workspace is never counted here" },
                        paused: { type: "integer", description: "On pause (by the plan or by a person)" },
                        suspended: { type: "integer", description: "Stopped by the platform" },
                        closed: { type: "integer" },
                    },
                },
                paused: { type: "integer", description: "2.1p: how many workspaces are paused (the same number as by_status.paused)" },
                members: { type: "integer", description: "Active members of all the workspaces together" },
                by_plan: { type: "array", items: { type: "object", required: ["plan_code", "plan_name", "count"], properties: { plan_code: maybeText(), plan_name: maybeText(`The name of the plan (null without a plan or when it no longer exists): show this, never the code. ${IN_LANGUAGE}`), count: { type: "integer" } } } },
            },
        },
        items: { type: "array", items: OVERVIEW_ITEM },
    },
});

/** A workspace the person may enter through their agency (GET /me/client_workspaces). */
export const ENTERABLE_CLIENT = namedSchema("EnterableClientWorkspace", {
    type: "object",
    required: ["id", "name", "status", "agency_id", "agency_name", "agency_role", "client_role", "paused"],
    properties: {
        id: text("Enter it with POST /me/organization { organization_id }"), name: text(), status: { type: "string", enum: ["active", "suspended"] },
        agency_id: text(), agency_name: text(),
        agency_role: text("The role of the person in the agency"),
        client_role: text("The role the rule of the agency gives them inside the workspace"),
        paused: { type: "boolean", description: "2.1p: true: the workspace is paused; it is listed, but entering it answers 409 workspace_paused" },
    },
});

/** GET/PUT /organization/agency_access: what the client decided about the agency that handed the workspace over. */
export const AGENCY_ACCESS = namedSchema("AgencyAccess", {
    type: "object",
    required: ["agency_name", "state", "collaborator_role", "transferred_at"],
    properties: {
        agency_name: text(),
        state: { type: "string", enum: ["pending", "collaborator"], description: "pending: the agency has no access until the owner decides; collaborator: it stays with collaborator_role at most" },
        collaborator_role: maybeText(),
        transferred_at: date(),
    },
});

/** DELETE /organization/agency_access. */
export const AGENCY_LEFT = namedSchema("AgencyLeft", {
    type: "object", required: ["left"], properties: { left: { type: "boolean", enum: [true] } },
});
