import { FindManyOptions } from "typeorm";
import { ConstTemplate } from "@TenshiJS/consts/Const";
import { User } from "@TenshiJS/entity/User";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { renderEmail } from "@TenshiJS/services/EmailServices/EmailCatalog";
import EmailService from "@TenshiJS/services/EmailServices/EmailService";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import { pickLanguage } from "@TenshiJS/i18n/PersonLanguage";

/*
    The rules of the email routes (EmailController only reads the request and answers): a message to
    one user by email, or to every user that matches some filters, always with the generic template
    in the language of each user.

    A refusal is an EmailRuleError; EMAIL_RULES (utils/EmailErrorRules.ts) gives its answer.
*/

export type EmailRuleCode =
    | "user_not_found"   // no user has that email
    | "no_recipients"    // no user matches the filters
    | "invalid_link";    // the link of unsubscribe is not one of this server

export class EmailRuleError extends RuleError<EmailRuleCode> {}

/** What a message says: its subject and its text (the template puts the name of each user). */
export interface EmailMessage {
    subject: string;
    body: string;
}

export class UserEmailService {

    constructor(private readonly users: UserRepository = new UserRepository()) {}

    /** Sends [message] to [user] with the generic template; true when the transport accepted it. */
    private async sendTo(user: User, message: EmailMessage, news: boolean = false): Promise<boolean> {
        // A message to many users is news ("newsEmail": it skips who unsubscribed and carries the one-click unsubscribe)
        const email = renderEmail(news ? ConstTemplate.NEWS_EMAIL : ConstTemplate.GENERIC_TEMPLATE_EMAIL, pickLanguage(user.language), {
            userName: user.first_name + " " + user.last_name,
            userId: String(user.id),
            emailSubject: message.subject,
            emailContent: message.body
        });
        return EmailService.getInstance().sendEmail({
            toMail: user.email,
            subject: email.subject,
            message: email.html,
            attachments: [],
            category: email.category,
            ...(email.headers ? { headers: email.headers } : {}),
        });
    }

    /** POST /email/send_email: [message] to the user with [email], or EmailRuleError when there is none. */
    async sendToUser(email: unknown, message: EmailMessage): Promise<void> {
        const user = await this.users.getUserByEmailParam(email as string);
        if (user === undefined || user === null) {
            throw new EmailRuleError("user_not_found", "No user has that email");
        }
        await this.sendTo(user, message);
    }

    /**
     * POST /email/send_email_all_users: [message] to every user that matches [filters], one after the
     * other and awaited. Answers how many users matched and how many emails were accepted.
     */
    async sendToMatching(logicalDelete: boolean, filters: FindManyOptions | null, message: EmailMessage): Promise<{ recipients: number; sent: number }> {
        const users: User[] | null = await this.users.findAll(logicalDelete, filters);
        if (users === undefined || users === null || users.length === 0) {
            throw new EmailRuleError("no_recipients", "No user matches the filters");
        }
        // Awaited one by one (before 2.0, forEach(async) left the sends unwatched: their errors were
        // unhandled rejections and the answer came before any email)
        let sent = 0;
        for (const user of users) {
            if (await this.sendTo(user, message, true)) sent++;
        }
        return { recipients: users.length, sent };
    }
}
