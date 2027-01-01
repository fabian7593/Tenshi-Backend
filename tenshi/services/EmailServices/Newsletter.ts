import { EntityManager, IsNull } from "typeorm";
import { Consent } from "tenshi/entity/Consent";
import { User } from "tenshi/entity/User";
import { eventBus } from "tenshi/events/EventBus";
import { systemContext } from "tenshi/events/EventContext";
import { EventContext } from "tenshi/events/TenshiEvents";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { withTransaction } from "tenshi/persistance/Transaction";
import { NewsConsent, newsConsent } from "tenshi/privacy/NewsConsent";
import { EmailStatus, NewsVia, setEmailStatusOf } from "tenshi/services/EmailServices/EmailDelivery";

/*
    Who gets the news by email, and the one place that changes it.

    Without a consent to ask (the default) everybody gets the news until they unsubscribe: only users.email_status counts.
    With one (EMAIL.NEWSLETTER.ENABLED, or EMAIL.ANNOUNCEMENT_CONSENT) a person gets them when BOTH say yes:

      the consent       a row of the table consents of that type that was not taken back: the proof of the yes, with its version and date
      the address       users.email_status "ok": it did not unsubscribe, bounce or complain

    The two always move together, whoever asks: the box of the sign-up, the switch of the profile, the page of privacy and the link of
    an email. So every screen says the same (newsStateOf), and nobody is subscribed without having said yes.

        newsConsent()       the consent in force, or null, and newsletterOn(): whether people are asked (tenshi/privacy/NewsConsent.ts)
        newsStateOf()       whether a person gets the news, and whether they ever answered
        changeNews()        the yes or the no of a person: the consent and the address in one transaction
        followNewsConsent() the consent changed on its own (POST and DELETE /privacy/consents): the address follows it
*/

export interface NewsState {
    /** The person gets the emails of news */
    subscribed: boolean;
    /** The person said yes or no at some time. false = nobody asked them yet (an account from before, or one made with Google) */
    answered: boolean;
}

/** The account the functions work on: its id and the state of its address now. */
export interface NewsAccount {
    id: string;
    email_status: EmailStatus | null | undefined;
}

/** Whether [account] gets the news, and whether it ever answered. */
export async function newsStateOf(account: NewsAccount): Promise<NewsState> {
    const delivered = (account.email_status ?? "ok") === "ok";
    const consent = newsConsent();
    if (consent === null) return { subscribed: delivered, answered: true };
    const rows = await (await Database.getInstance()).getRepository(Consent).find({ where: { user_id: String(account.id), type: consent.type } });
    return {
        subscribed: delivered && rows.some(row => row.revoked_at === null),
        answered: !delivered || rows.length > 0,
    };
}

/** Whether the account with [email] gave the consent of the news (true when there is none to give, or the address has no account). */
export async function gaveNewsConsent(email: string): Promise<boolean> {
    const consent = newsConsent();
    const dataSource = Database.current();
    if (consent === null || dataSource === null || dataSource.isInitialized !== true) return true;
    const user = await dataSource.getRepository(User).findOne({ where: { email, is_deleted: false }, select: { id: true } });
    if (user === null) return true;
    return (await dataSource.getRepository(Consent).count({ where: { user_id: String(user.id), type: consent.type, revoked_at: IsNull() } })) > 0;
}

/**
 * The yes ([wanted] true) or the no of [account]: the consent is given or taken back and the address follows, in one transaction. An
 * address that bounced or complained stays so (they are facts of the provider): a yes changes nothing there, a no still takes the
 * consent back. The events go to the audit after the commit. Answers the state that is left.
 */
export async function changeNews(account: NewsAccount, wanted: boolean, via: NewsVia,
    options: { ipAddress?: string | null; context?: EventContext } = {}): Promise<NewsState> {
    const userId = String(account.id);
    const from = account.email_status ?? "ok";
    if (wanted && from !== "ok" && from !== "unsubscribed") return newsStateOf(account);
    const consent = newsConsent();
    const context = options.context ?? systemContext();
    const target: EmailStatus = wanted ? "ok" : from === "ok" ? "unsubscribed" : from;
    await withTransaction(async (manager) => {
        if (consent !== null && await writeConsent(manager, userId, consent, wanted, options.ipAddress ?? null)) {
            if (wanted) await eventBus.publish("consent.granted", { userId, type: consent.type, version: consent.version, context });
            else await eventBus.publish("consent.revoked", { userId, type: consent.type, context });
        }
        await setEmailStatusOf(userId, from, target, via, { manager, context });
    });
    return { subscribed: wanted, answered: true };
}

/** Gives or takes back the consent; whether something changed. An older version that is still given counts as given. */
async function writeConsent(manager: EntityManager, userId: string, consent: NewsConsent, wanted: boolean, ipAddress: string | null): Promise<boolean> {
    const repository = manager.getRepository(Consent);
    const given = await repository.find({ where: { user_id: userId, type: consent.type, revoked_at: IsNull() } });
    if (wanted) {
        if (given.some(row => row.version === consent.version)) return false;
        await repository.save(repository.create({
            user_id: userId, type: consent.type, version: consent.version, granted_at: new Date(), revoked_at: null,
            ip_address: ipAddress ? ipAddress.slice(0, 45) : null,
        }));
        return true;
    }
    if (given.length === 0) return false;
    await repository.update({ user_id: userId, type: consent.type, revoked_at: IsNull() }, { revoked_at: new Date() });
    return true;
}

/**
 * The person gave or took back the consents of [types] on their own (POST and DELETE /privacy/consents): when one is the consent of
 * the news, the address follows it, so the switch of the profile says the same.
 */
export async function followNewsConsent(userId: string, types: ReadonlyArray<string>, given: boolean, context: EventContext, manager: EntityManager | null = null): Promise<void> {
    const consent = newsConsent();
    if (consent === null || !types.includes(consent.type)) return;
    const source = manager ?? await Database.getInstance();
    const user = await source.getRepository(User).findOne({ where: { id: userId }, select: { id: true, email_status: true } });
    if (user === null) return;
    const from = (user.email_status ?? "ok") as EmailStatus;
    if (given ? from === "unsubscribed" : from === "ok") {
        await setEmailStatusOf(userId, from, given ? "ok" : "unsubscribed", "consent", { manager, context });
    }
}
