import { Raw } from "typeorm";

/*
    ?topic= of GET /audit: the trail by what it is about, so nobody has to know the name of an event. A topic
    is a list of beginnings of actions. An action of a project ("order.refunded") is found with ?action=.
*/
export const AUDIT_TOPICS: Readonly<Record<string, readonly string[]>> = Object.freeze({
    access: ["user.logged_in", "user.login_failed", "user.logged_out", "session.", "user.two_factor_", "user.password_changed"],
    accounts: ["user.registered", "user.profile_updated", "user.email_", "oauth.", "consent.", "privacy."],
    roles: ["role.", "user.role_changed", "organization.role_"],
    companies: ["organization.", "tenant."],
    money: ["payment", "receipt.", "billing_details.", "subscription.", "plan", "coupon.", "credit"],
    ai: ["ai.", "ai_", "rag_", "mcp", "embeddings.", "customer_chat."],
    platform: ["module.", "config.", "cache.", "email.", "upload.", "schedule.", "report_dashboard.", "webhook", "lead."],
    data: ["entity."],
});

/** The condition on the action of [topic], or null when it is not one of them. */
export function auditTopic(topic: string) {
    const starts = Object.prototype.hasOwnProperty.call(AUDIT_TOPICS, topic) ? AUDIT_TOPICS[topic] : null;
    if (starts === null) return null;
    // The beginnings are fixed text of this file; "_" is any character in a LIKE, so it is escaped
    const values = Object.fromEntries(starts.map((start, index) => [`topic${index}`, `${start.replace(/_/g, "\\_")}%`]));
    const anyStart = (column: string) => starts.map((_, index) => `${column} LIKE :topic${index}`).join(" OR ");
    return Raw(column => `(${anyStart(column)})`, values);
}
