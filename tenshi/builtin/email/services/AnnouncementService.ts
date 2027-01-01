import { ConstTemplate } from "@TenshiJS/consts/Const";
import { EmailAnnouncement } from "@TenshiJS/entity/EmailAnnouncement";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { Language, isSupportedLanguage } from "@TenshiJS/i18n/Languages";
import { activeLanguages, defaultLanguage, pickLanguage } from "@TenshiJS/i18n/ActiveLanguages";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { newsConsent } from "@TenshiJS/privacy/NewsConsent";
import { renderEmail } from "@TenshiJS/services/EmailServices/EmailCatalog";
import EmailService from "@TenshiJS/services/EmailServices/EmailService";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { AccountStatusEnum } from "@TenshiJS/enums/AccountStatusEnum";
import { jobQueue } from "@TenshiJS/queue/JobQueue";
import { getPlanCatalog } from "@TenshiJS/billing/PlanCatalog";
import { textIn } from "@TenshiJS/i18n/Translations";

/*
    Phase 4, step 6: the announcements of the platform. The super admin writes one text per language, chooses who gets it
    (everyone, the people of some plans, the people of some companies), sees how many people get it and a preview in each
    language, and sends it. The queue sends it (job "email.announcement"): one email per person, in the language of the person
    (the default language, else the first one written, when there is no text in theirs).

    It is news (the template "newsEmail", category "news"): who unsubscribed, bounced or marked an email as spam never gets it,
    and with EMAIL.NEWSLETTER on (or EMAIL.ANNOUNCEMENT_CONSENT set) only who said yes (and did not take it back). Every email carries the
    one-click unsubscribe.

    The audience is read with plain SQL on purpose: an announcement belongs to the platform, it is never inside one company.
      - plans: who owns a current subscription to one of the plans (in a SaaS with companies, the active members of a company
        that owns it). Who is on the default plan without a subscription is not counted.
      - companies (only with companies): the active members of those companies.
*/

export const ANNOUNCEMENT_JOB = "email.announcement";

export type AudienceKind = "everyone" | "plans" | "companies";
export const AUDIENCE_KINDS: readonly AudienceKind[] = ["everyone", "plans", "companies"];

export interface Audience {
    kind: AudienceKind;
    /** Plan codes (plans) or company ids (companies); [] for everyone */
    ids: string[];
}

export interface AnnouncementText {
    subject: string;
    body: string;
}

export type AnnouncementTexts = Partial<Record<Language, AnnouncementText>>;

export type AnnouncementRuleCode =
    | "invalid_texts"      // no text, a language that is not on, a subject or a body empty or too long
    | "invalid_audience"   // an unknown kind, no plans or companies chosen, plans without billing, companies without companies
    | "no_recipients"      // nobody would get it
    | "not_found";         // GET of an announcement that does not exist

export class AnnouncementRuleError extends RuleError<AnnouncementRuleCode> {}

export const LIMITS = Object.freeze({ SUBJECT: 150, BODY: 10000, IDS: 100 });
/** How many people the job reads and sends at a time (each batch saves where it got to) */
const BATCH = 200;

/** Who may get an announcement now: the people of the audience, and why some of them will not. */
export interface AudienceCount {
    /** The people of the audience with an active account */
    matching: number;
    /** The ones that will get it */
    recipients: number;
    /** Left out because they unsubscribed from the news (or their address bounced or complained) */
    unsubscribed: number;
    /** Left out because they did not give EMAIL.ANNOUNCEMENT_CONSENT (0 when it is not set) */
    without_consent: number;
    /** How many get it in each language */
    by_language: Array<{ language: Language; people: number }>;
}

export interface AnnouncementPreview {
    language: Language;
    subject: string;
    html: string;
    text: string;
}

export interface AnnouncementView {
    id: number;
    subject: string;
    languages: Language[];
    audience: AudienceKind;
    audience_ids: string[];
    status: string;
    recipients: number;
    sent: number;
    created_date: Date;
    finished_date: Date | null;
}

interface Person {
    id: string;
    email: string;
    first_name: string | null;
    last_name: string | null;
    language: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** The texts of a body: one per active language, each with a subject and a body; AnnouncementRuleError otherwise. */
export function readTexts(raw: unknown): AnnouncementTexts {
    if (!isRecord(raw)) throw new AnnouncementRuleError("invalid_texts", "texts must be an object: { \"en\": { \"subject\": \"...\", \"body\": \"...\" } }");
    const active = activeLanguages();
    const texts: AnnouncementTexts = {};
    for (const [language, value] of Object.entries(raw)) {
        if (!isSupportedLanguage(language) || !active.includes(language)) {
            throw new AnnouncementRuleError("invalid_texts", `"${language.slice(0, 10)}" is not a language of this application`);
        }
        if (!isRecord(value)) throw new AnnouncementRuleError("invalid_texts", `The text in ${language} needs a subject and a body`);
        const subject = typeof value.subject === "string" ? value.subject.trim() : "";
        const body = typeof value.body === "string" ? value.body.trim() : "";
        if (subject === "" || body === "") throw new AnnouncementRuleError("invalid_texts", `The text in ${language} needs a subject and a body`);
        if (subject.length > LIMITS.SUBJECT || body.length > LIMITS.BODY) {
            throw new AnnouncementRuleError("invalid_texts", `The subject has at most ${LIMITS.SUBJECT} characters and the body ${LIMITS.BODY}`);
        }
        texts[language] = { subject, body };
    }
    if (Object.keys(texts).length === 0) throw new AnnouncementRuleError("invalid_texts", "Write the announcement in at least one language");
    return texts;
}

/** The audience of a body ({ kind, ids }); AnnouncementRuleError when it does not fit this application. */
export function readAudience(raw: unknown): Audience {
    if (!isRecord(raw) || !(AUDIENCE_KINDS as readonly unknown[]).includes(raw.kind)) {
        throw new AnnouncementRuleError("invalid_audience", "audience.kind is everyone, plans or companies");
    }
    const kind = raw.kind as AudienceKind;
    if (kind === "everyone") return { kind, ids: [] };
    if (kind === "plans" && !moduleRegistry.isActive("billing")) throw new AnnouncementRuleError("invalid_audience", "This application has no plans");
    if (kind === "companies" && !isMultiTenant()) throw new AnnouncementRuleError("invalid_audience", "This application has no companies");
    const ids = Array.isArray(raw.ids) ? [...new Set(raw.ids.filter((id): id is string => typeof id === "string" && id.trim() !== "").map(id => id.trim().slice(0, 100)))] : [];
    if (ids.length === 0 || ids.length > LIMITS.IDS) {
        throw new AnnouncementRuleError("invalid_audience", `Choose from 1 to ${LIMITS.IDS} ${kind}`);
    }
    return { kind, ids };
}

/** The text a person in [language] reads: theirs, else the one of the default language, else the first one written. */
export function textFor(texts: AnnouncementTexts, language: Language): { language: Language; text: AnnouncementText } {
    const order: Language[] = [language, defaultLanguage(), ...(Object.keys(texts) as Language[])];
    const chosen = order.find(candidate => texts[candidate] !== undefined) as Language;
    return { language: chosen, text: texts[chosen] as AnnouncementText };
}

/** The WHERE of the people of [audience] with an active account (users as "u"), and its values. */
function audienceWhere(audience: Audience): { sql: string; values: unknown[] } {
    const base = "u.is_deleted = 0 AND u.account_status = ? AND u.is_active_from_email = 1";
    const values: unknown[] = [AccountStatusEnum.Active];
    if (audience.kind === "plans") {
        const owners = isMultiTenant()
            ? "SELECT m.user_id FROM organization_members m JOIN subscriptions s ON s.current_owner = m.organization_id " +
              "WHERE s.plan_code IN (?) AND m.status = 'active' AND m.is_deleted = 0"
            : "SELECT s.current_owner FROM subscriptions s WHERE s.current_owner IS NOT NULL AND s.plan_code IN (?)";
        return { sql: `${base} AND u.id IN (${owners})`, values: [...values, audience.ids] };
    }
    if (audience.kind === "companies") {
        const members = "SELECT m.user_id FROM organization_members m JOIN organizations o ON o.id = m.organization_id " +
            "WHERE m.organization_id IN (?) AND m.status = 'active' AND m.is_deleted = 0 AND o.is_deleted = 0";
        return { sql: `${base} AND u.id IN (${members})`, values: [...values, audience.ids] };
    }
    return { sql: base, values };
}

/** The part of the WHERE that leaves out who does not want news (and who lacks the consent). */
function deliveryWhere(): { sql: string; values: unknown[] } {
    const consent = newsConsent()?.type ?? null;
    const subscribed = "(u.email_status IS NULL OR u.email_status = 'ok')";
    return consent === null
        ? { sql: subscribed, values: [] }
        : { sql: `${subscribed} AND ${consentExists()}`, values: [consent] };
}

const consentExists = (): string => "EXISTS (SELECT 1 FROM consents c WHERE c.user_id = u.id AND c.type = ? AND c.revoked_at IS NULL)";

async function query(sql: string, values: unknown[]): Promise<any[]> {
    return (await Database.getInstance()).query(sql, values);
}

function viewOf(row: EmailAnnouncement): AnnouncementView {
    const texts = parseTexts(row.texts);
    const languages = Object.keys(texts) as Language[];
    return {
        id: Number(row.id),
        subject: textFor(texts, defaultLanguage()).text.subject,
        languages,
        audience: row.audience as AudienceKind,
        audience_ids: parseIds(row.audience_ids),
        status: row.status,
        recipients: Number(row.recipients),
        sent: Number(row.sent),
        created_date: row.created_date,
        finished_date: row.finished_date ?? null,
    };
}

function parseTexts(json: string): AnnouncementTexts {
    try {
        const value = JSON.parse(json);
        return isRecord(value) ? value as AnnouncementTexts : {};
    } catch {
        return {};
    }
}

function parseIds(json: string): string[] {
    try {
        const value = JSON.parse(json);
        return Array.isArray(value) ? value.map(String) : [];
    } catch {
        return [];
    }
}

/** The email a [person] gets for [texts]. */
function emailFor(person: Person, texts: AnnouncementTexts) {
    const { language, text } = textFor(texts, pickLanguage(person.language));
    return renderEmail(ConstTemplate.NEWS_EMAIL, language, {
        userName: [person.first_name, person.last_name].filter(Boolean).join(" "),
        userId: String(person.id),
        emailSubject: text.subject,
        emailContent: text.body,
    });
}

export class AnnouncementService {

    /** How many people get the news today: what the screen says before anybody writes. */
    async subscribed(): Promise<number> {
        const where = audienceWhere({ kind: "everyone", ids: [] });
        const delivery = deliveryWhere();
        const [row] = await query(`SELECT COUNT(*) AS people FROM users u WHERE ${where.sql} AND ${delivery.sql}`, [...where.values, ...delivery.values]);
        return Number(row?.people ?? 0);
    }

    /** How many people [audience] reaches now, and why the others are left out. */
    async count(audience: Audience, texts: AnnouncementTexts | null = null): Promise<AudienceCount> {
        const where = audienceWhere(audience);
        const consent = newsConsent()?.type ?? null;
        const [totals] = await query(
            "SELECT COUNT(*) AS matching, " +
            "SUM(CASE WHEN u.email_status IS NULL OR u.email_status = 'ok' THEN 0 ELSE 1 END) AS unsubscribed" +
            (consent === null ? "" : `, SUM(CASE WHEN (u.email_status IS NULL OR u.email_status = 'ok') AND NOT ${consentExists()} THEN 1 ELSE 0 END) AS without_consent`) +
            ` FROM users u WHERE ${where.sql}`,
            consent === null ? where.values : [consent, ...where.values]);
        const delivery = deliveryWhere();
        const languages = await query(
            `SELECT u.language AS language, COUNT(*) AS people FROM users u WHERE ${where.sql} AND ${delivery.sql} GROUP BY u.language`,
            [...where.values, ...delivery.values]);
        const byLanguage = new Map<Language, number>();
        for (const row of languages) {
            const person = pickLanguage(row.language);
            const language = texts === null ? person : textFor(texts, person).language;
            byLanguage.set(language, (byLanguage.get(language) ?? 0) + Number(row.people));
        }
        const recipients = [...byLanguage.values()].reduce((sum, people) => sum + people, 0);
        return {
            matching: Number(totals?.matching ?? 0),
            recipients,
            unsubscribed: Number(totals?.unsubscribed ?? 0),
            without_consent: Number(totals?.without_consent ?? 0),
            by_language: [...byLanguage.entries()].sort((a, b) => b[1] - a[1]).map(([language, people]) => ({ language, people })),
        };
    }

    /** The count and the email of each language written, as [viewer] (the super admin) would get it. */
    async preview(viewerId: string, audience: Audience, texts: AnnouncementTexts): Promise<AudienceCount & { previews: AnnouncementPreview[] }> {
        const [viewer] = await query("SELECT id, email, first_name, last_name, language FROM users WHERE id = ? LIMIT 1", [viewerId]);
        const previews = (Object.keys(texts) as Language[]).map(language => {
            const text = texts[language] as AnnouncementText;
            const email = renderEmail(ConstTemplate.NEWS_EMAIL, language, {
                userName: viewer ? [viewer.first_name, viewer.last_name].filter(Boolean).join(" ") : "",
                userId: String(viewerId),
                emailSubject: text.subject,
                emailContent: text.body,
            }, { scheme: "light" });
            return { language, subject: email.subject, html: email.html, text: email.text };
        });
        return { ...await this.count(audience, texts), previews };
    }

    /**
     * Saves the announcement and hands it to the queue (or sends it now when the module queue is off). Refused with no_recipients
     * when nobody would get it. Answers it as the list shows it.
     */
    async send(viewerId: string, audience: Audience, texts: AnnouncementTexts): Promise<AnnouncementView> {
        const { recipients } = await this.count(audience, texts);
        if (recipients === 0) throw new AnnouncementRuleError("no_recipients", "Nobody would get this announcement");
        const repository = (await Database.getInstance()).getRepository(EmailAnnouncement);
        const saved = await repository.save(Object.assign(new EmailAnnouncement(), {
            texts: JSON.stringify(texts), audience: audience.kind, audience_ids: JSON.stringify(audience.ids),
            status: "queued", recipients, sent: 0, resume_after: null, created_by: viewerId,
        }));
        if (moduleRegistry.isActive("queue")) {
            await jobQueue.enqueue(ANNOUNCEMENT_JOB, { announcementId: Number(saved.id) }, { queue: "email", idempotencyKey: `announcement:${saved.id}` });
        } else {
            await this.deliver(Number(saved.id));
        }
        return viewOf(await repository.findOneByOrFail({ id: saved.id }));
    }

    /**
     * The job: sends [announcementId] to its audience, in batches ordered by user id. Each batch saves where it got to, so a retry
     * after a failure continues there and nobody gets it twice. The audience is read again now: who unsubscribed in between is
     * left out.
     */
    async deliver(announcementId: number): Promise<void> {
        const repository = (await Database.getInstance()).getRepository(EmailAnnouncement);
        const row = await repository.findOneBy({ id: announcementId });
        if (row === null || row.status === "sent") return;
        const texts = parseTexts(row.texts);
        if (Object.keys(texts).length === 0) {
            await repository.update({ id: row.id }, { status: "failed", finished_date: new Date() });
            return;
        }
        const audience: Audience = { kind: row.audience as AudienceKind, ids: parseIds(row.audience_ids) };
        const where = audienceWhere(audience);
        const delivery = deliveryWhere();
        let after = row.resume_after ?? "";
        let sent = Number(row.sent);
        await repository.update({ id: row.id }, { status: "sending" });
        try {
            for (;;) {
                // users.id may be a UUID column, where u.id > '' is NULL: the first batch has no lower bound
                const people: Person[] = await query(
                    `SELECT u.id, u.email, u.first_name, u.last_name, u.language FROM users u WHERE ${where.sql} AND ${delivery.sql}` +
                    `${after === "" ? "" : " AND u.id > ?"} ORDER BY u.id LIMIT ${BATCH}`,
                    after === "" ? [...where.values, ...delivery.values] : [...where.values, ...delivery.values, after]);
                if (people.length === 0) break;
                for (const person of people) {
                    const email = emailFor(person, texts);
                    const accepted = await EmailService.getInstance().sendEmail({
                        toMail: person.email, subject: email.subject, message: email.html, attachments: [], category: "news",
                        ...(email.headers ? { headers: email.headers } : {}),
                    });
                    if (accepted) sent++;
                }
                after = String(people[people.length - 1].id);
                await repository.update({ id: row.id }, { sent, resume_after: after });
            }
            await repository.update({ id: row.id }, { status: "sent", sent, finished_date: new Date() });
        } catch (error) {
            // The queue tries again (from where it got to); until then the list says it failed
            await repository.update({ id: row.id }, { status: "failed", sent, resume_after: after || null });
            throw error;
        }
    }

    /** The announcements, the newest first. */
    async list(page: number, size: number): Promise<{ rows: AnnouncementView[]; total: number }> {
        const repository = (await Database.getInstance()).getRepository(EmailAnnouncement);
        const [rows, total] = await repository.findAndCount({ order: { id: "DESC" }, skip: (page - 1) * size, take: size });
        return { rows: rows.map(viewOf), total };
    }

    /** What the screen offers to choose: the plans (when billing is on) and whether there are companies. */
    async audiences(language: Language, search: string | null): Promise<{ kinds: AudienceKind[]; plans: Array<{ code: string; name: string }>; companies: Array<{ id: string; name: string }> }> {
        const kinds: AudienceKind[] = ["everyone"];
        let plans: Array<{ code: string; name: string }> = [];
        if (moduleRegistry.isActive("billing")) {
            kinds.push("plans");
            const snapshot = await getPlanCatalog().snapshot();
            plans = snapshot.plans.map(plan => ({ code: plan.code, name: textIn(plan, language).name }));
        }
        let companies: Array<{ id: string; name: string }> = [];
        if (isMultiTenant()) {
            kinds.push("companies");
            const like = search === null ? null : `%${search.replace(/[\\%_]/g, character => `\\${character}`)}%`;
            const rows = await query(
                `SELECT id, name FROM organizations WHERE is_deleted = 0${like === null ? "" : " AND name LIKE ?"} ORDER BY name LIMIT 20`,
                like === null ? [] : [like]);
            companies = rows.map((row: any) => ({ id: String(row.id), name: String(row.name) }));
        }
        return { kinds, plans, companies };
    }
}
