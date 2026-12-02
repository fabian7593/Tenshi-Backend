import { User } from "@TenshiJS/entity/User";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import { EmailStatus, setEmailStatus, setEmailStatusOf } from "@TenshiJS/services/EmailServices/EmailDelivery";
import { userOfUnsubscribeToken } from "@TenshiJS/services/EmailServices/Unsubscribe";
import { emailWebhookProvider } from "@TenshiJS/services/EmailServices/Webhooks/EmailWebhookRegistry";
import { EmailWebhookRequest } from "@TenshiJS/services/EmailServices/Webhooks/IEmailWebhookProvider";
import { EmailRuleError } from "@TenshiJS/builtin/email/services/UserEmailService";

/*
    The delivery state of the emails (users.email_status, see tenshi/services/EmailServices/EmailDelivery.ts), from the outside:

      - the links of the emails of news: unsubscribe in one click and subscribe again (a signed token says which user);
      - the webhooks of the email provider: a hard bounce makes the address "bounced", a complaint "complained".

    "bounced" and "complained" are facts of the provider: the user cannot undo them with a link (nor the switch of the profile).
*/

/** What the links answer: the state and whether the user receives news. */
export interface SubscriptionState {
    email_status: EmailStatus;
    subscribed: boolean;
    /** The language of the user (the page of the link speaks it) */
    language: string | null;
}

export class EmailDeliveryService {

    constructor(private readonly users: UserRepository = new UserRepository()) {}

    private async userOfToken(token: unknown): Promise<User> {
        const userId = userOfUnsubscribeToken(token);
        const user = userId === null ? null : await this.users.findById(userId, true);
        if (!user) throw new EmailRuleError("invalid_link", "The link is not valid");
        return user;
    }

    private stateOf(user: User, status: EmailStatus): SubscriptionState {
        return { email_status: status, subscribed: status === "ok", language: user.language ?? null };
    }

    /** GET of the link: the state, changing nothing (a mail scanner that opens the link must not unsubscribe anyone). */
    async stateOfLink(token: unknown): Promise<SubscriptionState> {
        const user = await this.userOfToken(token);
        return this.stateOf(user, user.email_status);
    }

    /** POST /email/unsubscribe/:token (RFC 8058): "ok" becomes "unsubscribed"; the other states stay. */
    async unsubscribe(token: unknown): Promise<SubscriptionState> {
        const user = await this.userOfToken(token);
        const changed = user.email_status === "ok" && await setEmailStatusOf(String(user.id), "ok", "unsubscribed", "unsubscribe");
        return this.stateOf(user, changed ? "unsubscribed" : user.email_status);
    }

    /** POST /email/resubscribe/:token: "unsubscribed" becomes "ok"; "bounced" and "complained" stay (they are the provider's facts). */
    async resubscribe(token: unknown): Promise<SubscriptionState> {
        const user = await this.userOfToken(token);
        const changed = user.email_status === "unsubscribed" && await setEmailStatusOf(String(user.id), "unsubscribed", "ok", "resubscribe");
        return this.stateOf(user, changed ? "ok" : user.email_status);
    }

    /**
     * POST /email/webhooks/:provider: the provider verifies the signature of the exact bytes and says what happened. Answers how
     * many addresses it named and how many changed. An address without an account is skipped.
     */
    async receiveWebhook(providerName: string, request: EmailWebhookRequest): Promise<{ events: number; updated: number }> {
        const provider = emailWebhookProvider(providerName);
        provider.verify(request);
        const events = provider.parse(request);
        let updated = 0;
        for (const event of events) {
            if (await setEmailStatus(event.email, event.status, "webhook")) updated++;
        }
        return { events: events.length, updated };
    }
}