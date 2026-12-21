import { defineListSpec } from "tenshi/generics/ListQuery";

/*
    What each list of the core allows (sort, order, q and simple filters, see ListQuery.ts). The column names are the
    ones of the entity (or of the answer, for the lists that are cut in memory). A module of an application declares its
    own with defineListSpec() and setListQuery(); the generator of CRUDs (automation/) writes one for every new entity.
*/

export const USER_LIST = defineListSpec({
    sort: ["email", "first_name", "last_name", "user_name", "role_code", "account_status", "created_date", "last_login_at"],
    search: ["email", "first_name", "last_name", "user_name"],
    filters: { role_code: "eq", account_status: "eq", is_active_from_email: "bool", created_date: "date" },
});

export const ROLE_LIST = defineListSpec({
    sort: ["code", "name", "level", "is_public", "is_default"],
    search: ["code", "name", "description"],
    filters: { level: "number", is_public: "bool", is_default: "bool", system_key: "eq" },
});

export const ORGANIZATION_LIST = defineListSpec({
    sort: ["name", "status", "created_date"],
    search: ["name"],
    filters: { status: "eq", created_date: "date" },
});

/**
 * The members: the person (first_name, last_name, email of users) is read with a join, so q and the orders name / email
 * work in the database (the repository of the members runs this list with a query builder, alias "m").
 */
export const MEMBER_LIST = defineListSpec({
    sort: ["id", "user_id", "role_code", "status", "last_used_at", "created_date", "name", "email"],
    joins: { person: { table: "users", from: "user_id", skipDeleted: true } },
    sortBy: { name: ["person.first_name", "person.last_name"], email: ["person.email"] },
    search: ["person.first_name", "person.last_name", "person.email"],
    filters: { role_code: "eq", status: "eq", user_id: "eq", created_date: "date" },
});

export const INVITATION_LIST = defineListSpec({
    sort: ["id", "email", "role_code", "status", "expires_at", "created_date"],
    search: ["email"],
    filters: { role_code: "eq", status: "eq", created_date: "date" },
});

export const PLAN_LIST = defineListSpec({
    sort: ["code", "name", "sort_order", "status", "created_date"],
    search: ["code", "name"],
    filters: { status: "eq", is_public: "bool" },
});

export const COUPON_LIST = defineListSpec({
    sort: ["code", "name", "status", "redeemed_count", "expires_at", "created_date"],
    search: ["code", "name"],
    filters: { status: "eq", discount_type: "eq", created_date: "date" },
});

export const PAYMENT_LIST = defineListSpec({
    sort: ["id", "amount", "status", "provider", "created_date", "succeeded_at"],
    search: ["reference"],
    filters: { status: "eq", provider: "eq", flow: "eq", currency: "eq", user_id: "eq", created_date: "date" },
});

export const CREDIT_LEDGER_LIST = defineListSpec({
    sort: ["id", "type", "amount", "created_date"],
    search: ["reason", "reference"],
    filters: { type: "eq", used_by_organization_id: "eq", created_date: "date" },
});

export const AUDIT_LIST = defineListSpec({
    sort: ["id", "action", "entity", "actor_id", "created_date"],
    search: ["action", "entity", "entity_id", "actor_id"],
    filters: { action: "eq", entity: "eq", actor_id: "eq", is_security: "bool", created_date: "date" },
});

export const NOTIFICATION_LIST = defineListSpec({
    sort: ["id", "code", "type", "subject", "language", "created_date"],
    search: ["code", "subject"],
    // A template has one row per language (its versions share the code)
    filters: { code: "eq", type: "eq", language: "eq", created_date: "date" },
});

export const USER_NOTIFICATION_LIST = defineListSpec({
    sort: ["id", "subject", "is_read", "created_date"],
    search: ["subject"],
    filters: { is_read: "bool", created_date: "date" },
});

export const DOCUMENT_LIST = defineListSpec({
    sort: ["id", "title", "file_name", "extension", "type", "created_date"],
    search: ["title", "file_name", "description"],
    filters: { type: "eq", extension: "eq", is_public: "bool", user_id: "eq", created_date: "date" },
});

export const WEBHOOK_LIST = defineListSpec({
    sort: ["id", "url", "is_active", "created_date"],
    search: ["url", "description"],
    filters: { is_active: "bool", user_id: "eq" },
});

export const JOB_LIST = defineListSpec({
    sort: ["id", "type", "queue", "status", "attempts", "run_at", "created_date", "finished_at"],
    search: ["type"],
    filters: { status: "eq", type: "eq", queue: "eq", created_date: "date" },
});
