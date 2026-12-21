import { Language, SUPPORTED_LANGUAGES } from "tenshi/i18n/Languages";
import { activeLanguages } from "tenshi/i18n/ActiveLanguages";
import { hasText, translate } from "tenshi/i18n/Texts";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";

/*
    Phase 4, the catalog of the events a webhook can send (GET /webhooks/events): each event with a stable name, its group, a title and a
    description in every language, an example of what it sends and a version.

    Which events exist is a decision of the project (WEBHOOKS.EVENTS); this file only says what each one is. The events of Tenshi have
    their texts in tenshi/data/json/i18n/webhooks.<language>.json ("event.<name>.title", "event.<name>.description", "group.<key>").
    An application declares its own in the onLoad of its module, with its texts in code:

        declareWebhookGroup("reservations", { en: "Reservations", es: "Reservas" });
        declareWebhookEvent({
            name: "reservation.created", group: "reservations", version: 1, module: "reservations",
            texts: { en: { title: "A reservation was made", description: "Someone booked a table." }, es: { ... } },
            example: { reservationId: 81, organizationId: "…", people: 4, date: "2026-12-24" },
        });

    and adds "reservation.created" to WEBHOOKS.EVENTS (and to TenshiEventMap by declaration merging). The payload of an event carries
    ids and small facts, never secrets or whole records, and the organizationId of the company it belongs to (its destinations receive
    it only then).

    The version changes only when a field is removed or changes meaning; adding a field keeps it.
*/

/** The title and the description of an event in one language. */
export interface WebhookEventText {
    title: string;
    description: string;
}

export interface WebhookEventDefinition {
    /** The stable name ("payment.succeeded"): the same as the event of the bus */
    name: string;
    /** The group of the screens ("payments", or one an application declared) */
    group: string;
    /** 1 unless a field was removed or changed meaning */
    version?: number;
    /** What the "data" of a delivery holds, with sample values */
    example: Record<string, unknown>;
    /** The module the event comes from: while it is off, the event is not offered */
    module?: string;
    /** Only offered in a SaaS with companies (the team, the chat for customers) */
    companiesOnly?: boolean;
    /** An application gives its texts here; the events of Tenshi read them from the webhooks texts files */
    texts?: Partial<Record<Language, WebhookEventText>>;
}

/** One event as GET /webhooks/events answers it. */
export interface WebhookCatalogEntry {
    name: string;
    group: string;
    version: number;
    /** In the language of the request */
    title: string;
    description: string;
    /** In every active language */
    texts: Partial<Record<Language, WebhookEventText>>;
    /** The body of a delivery, as the receiver gets it */
    example: { id: string; type: string; created_at: string; data: Record<string, unknown> };
}

export interface WebhookCatalogGroup {
    key: string;
    name: string;
    names: Partial<Record<Language, string>>;
}

/** The group of an event nobody described. */
export const OTHER_GROUP = "other";

const SAMPLE_ORGANIZATION = "6f1c2b8e-3d4a-4f5b-9c7d-1e2f3a4b5c6d";
const SAMPLE_USER = "2a7d9c1e-8b3f-4e6a-b5d4-c3b2a1f0e9d8";
const SAMPLE_PAYMENT = { paymentId: 1042, reference: "PAY-7K2M9QX4TB", userId: SAMPLE_USER, amount: 2900, currency: "USD", provider: "stripe",
                         flow: "checkout", purpose: "subscription", planCode: "pro", organizationId: SAMPLE_ORGANIZATION };
const SAMPLE_SUBSCRIPTION = { subscriptionId: 318, userId: SAMPLE_USER, planCode: "pro", priceId: 12, organizationId: SAMPLE_ORGANIZATION,
                              status: "active", periodEnd: "2027-01-20T00:00:00.000Z" };
const SAMPLE_IMPORT = { importId: 77, importer: "contacts", userId: SAMPLE_USER, organizationId: SAMPLE_ORGANIZATION };
const SAMPLE_RUN = { runId: "9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e", name: "chat", userId: SAMPLE_USER, organizationId: SAMPLE_ORGANIZATION };
const SAMPLE_SCHEDULE = { scheduleId: 12, runId: "4e5f6a7b-8c9d-4e0f-a1b2-c3d4e5f6a7b8", kind: "task", userId: SAMPLE_USER, organizationId: SAMPLE_ORGANIZATION };

/** The events of Tenshi (the ones of DEFAULT_WEBHOOK_EVENTS). */
const BUILT_IN: ReadonlyArray<WebhookEventDefinition> = [
    { name: "payment.succeeded", group: "payments", module: "payments", example: SAMPLE_PAYMENT },
    { name: "payment.failed", group: "payments", module: "payments", example: { ...SAMPLE_PAYMENT, reason: "card_declined" } },
    { name: "payment.refunded", group: "payments", module: "payments", example: { ...SAMPLE_PAYMENT, refundId: 55, refundedAmount: 2900, full: true } },
    { name: "subscription.activated", group: "subscriptions", module: "billing", example: SAMPLE_SUBSCRIPTION },
    { name: "subscription.renewed", group: "subscriptions", module: "billing", example: SAMPLE_SUBSCRIPTION },
    { name: "subscription.past_due", group: "subscriptions", module: "billing", example: { ...SAMPLE_SUBSCRIPTION, status: "past_due" } },
    { name: "subscription.canceled", group: "subscriptions", module: "billing",
      example: { ...SAMPLE_SUBSCRIPTION, status: "canceled", atPeriodEnd: true, reason: "too_expensive" } },
    { name: "subscription.expired", group: "subscriptions", module: "billing", example: { ...SAMPLE_SUBSCRIPTION, status: "expired" } },
    { name: "organization.member_added", group: "team", module: "organizations", companiesOnly: true,
      example: { organizationId: SAMPLE_ORGANIZATION, userId: SAMPLE_USER, roleCode: "client", via: "invitation" } },
    { name: "organization.member_removed", group: "team", module: "organizations", companiesOnly: true,
      example: { organizationId: SAMPLE_ORGANIZATION, userId: SAMPLE_USER, via: "leave" } },
    { name: "organization.invitation_accepted", group: "team", module: "organizations", companiesOnly: true,
      example: { organizationId: SAMPLE_ORGANIZATION, invitationId: 64, userId: SAMPLE_USER } },
    { name: "import.finished", group: "imports", module: "uploads", example: { ...SAMPLE_IMPORT, processedRows: 123, importedRows: 120, failedRows: 3 } },
    { name: "import.failed", group: "imports", module: "uploads", example: { ...SAMPLE_IMPORT, processedRows: 0, importedRows: 0, failedRows: 0 } },
    { name: "ai_run.waiting_approval", group: "ai", module: "ai", example: SAMPLE_RUN },
    { name: "ai_run.finished", group: "ai", module: "ai", example: { ...SAMPLE_RUN, status: "completed", partial: false } },
    { name: "schedule.finished", group: "ai", module: "schedules", example: { ...SAMPLE_SCHEDULE, status: "done" } },
    { name: "schedule.failed", group: "ai", module: "schedules", example: { ...SAMPLE_SCHEDULE, reason: "no_credits", turnedOff: false } },
    // With companies it carries the company; without them, the account whose chat it is (userId)
    { name: "customer_chat.message_left", group: "customer_chat", module: "customer_chat",
      example: { organizationId: SAMPLE_ORGANIZATION, userId: null, conversationId: "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f" } },
];

/** The order of the groups of Tenshi on the screens; the ones of an application go after them. */
const BUILT_IN_GROUPS: ReadonlyArray<string> = ["payments", "subscriptions", "team", "imports", "ai", "customer_chat"];

const declared = new Map<string, WebhookEventDefinition>();
const declaredGroups = new Map<string, Partial<Record<Language, string>>>();

/** Describes an event of an application (call it in the onLoad of its module). The same name again replaces it. */
export function declareWebhookEvent(definition: WebhookEventDefinition): void {
    if (typeof definition?.name !== "string" || !/^[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,3}$/.test(definition.name)) {
        throw new Error(`A webhook event needs a name such as "reservation.created" (got ${JSON.stringify(definition?.name)})`);
    }
    if (typeof definition.group !== "string" || definition.group.trim() === "") {
        throw new Error(`The webhook event ${definition.name} needs a group`);
    }
    declared.set(definition.name, { ...definition, example: { ...(definition.example ?? {}) } });
}

/** The name of a group of an application, by language (English is used for a language it does not give). */
export function declareWebhookGroup(key: string, names: Partial<Record<Language, string>>): void {
    declaredGroups.set(key, { ...names });
}

/** Tests only: forgets what applications declared. */
export function resetWebhookCatalogForTests(): void {
    declared.clear();
    declaredGroups.clear();
}

/** What is known of [name]: what an application declared, else the one of Tenshi, else null. */
export function webhookEventDefinition(name: string): WebhookEventDefinition | null {
    return declared.get(name) ?? BUILT_IN.find(item => item.name === name) ?? null;
}

/** Whether the event can happen in this SaaS now: its module is on, and it has companies when it needs them. */
export function isWebhookEventAvailable(definition: WebhookEventDefinition | null): boolean {
    if (definition === null) return true;
    if (definition.companiesOnly && !isMultiTenant()) return false;
    return definition.module === undefined || isModuleActive(definition.module);
}

function textOf(definition: WebhookEventDefinition | null, name: string, language: Language): WebhookEventText {
    const own = definition?.texts?.[language] ?? definition?.texts?.en;
    if (own) return { title: own.title, description: own.description };
    if (hasText("webhooks", `event.${name}.title`)) {
        return { title: translate(language, "webhooks", `event.${name}.title`), description: translate(language, "webhooks", `event.${name}.description`) };
    }
    return { title: name, description: "" };
}

function groupName(key: string, language: Language): string {
    const own = declaredGroups.get(key);
    if (own) return own[language] ?? own.en ?? key;
    return hasText("webhooks", `group.${key}`) ? translate(language, "webhooks", `group.${key}`) : key;
}

/** The body a receiver gets for [type] with [data] (the envelope of WebhookDispatcher). */
export function exampleEnvelope(type: string, data: Record<string, unknown>) {
    return { id: "evt_3kq7Xh2nB9vLmP4tR8wZcY1d", type, created_at: "2026-12-20T15:04:05.000Z", data };
}

/**
 * The catalog of [events] (WEBHOOKS.EVENTS) for a person who reads [language]: only the events that can happen here, in the order of
 * their groups; with every group that has one.
 */
export function webhookCatalog(events: ReadonlyArray<string>, language: Language): { groups: WebhookCatalogGroup[]; events: WebhookCatalogEntry[] } {
    const languages = activeLanguages().filter(item => (SUPPORTED_LANGUAGES as readonly string[]).includes(item));
    const entries: WebhookCatalogEntry[] = [];
    for (const name of new Set(events)) {
        const definition = webhookEventDefinition(name);
        if (!isWebhookEventAvailable(definition)) continue;
        const own = textOf(definition, name, language);
        entries.push({
            name, group: definition?.group ?? OTHER_GROUP, version: definition?.version ?? 1, title: own.title, description: own.description,
            texts: Object.fromEntries(languages.map(item => [item, textOf(definition, name, item)])),
            example: exampleEnvelope(name, definition?.example ?? {}),
        });
    }
    const order = (group: string) => {
        const index = BUILT_IN_GROUPS.indexOf(group);
        return index >= 0 ? index : group === OTHER_GROUP ? 1000 : 500;
    };
    entries.sort((a, b) => order(a.group) - order(b.group));
    const keys = [...new Set(entries.map(entry => entry.group))];
    const groups = keys.map(key => ({ key, name: groupName(key, language), names: Object.fromEntries(languages.map(item => [item, groupName(key, item)])) }));
    return { groups, events: entries };
}
