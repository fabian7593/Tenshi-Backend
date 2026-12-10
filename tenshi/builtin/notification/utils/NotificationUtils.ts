/*
    Sends a notification to a user by email and records it in the notifications of that user. The texts are the ones of the version
    of the template in the language of the person (NotificationVersions.ts); what the caller gives wins for the stored row.
*/
import { ConstTemplate } from "@TenshiJS/consts/Const";
import { UserNotification } from "@TenshiJS/entity/UserNotification";
import { User } from "@TenshiJS/entity/User";
import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import EmailService from "@TenshiJS/services/EmailServices/EmailService";
import { getEmailTemplate, getMessageEmail } from "@TenshiJS/utils/htmlTemplateUtils";
import { PreferenceService } from "@TenshiJS/preferences/PreferenceService";
import { emailDefinition, renderEmail } from "@TenshiJS/services/EmailServices/EmailCatalog";
import { debuggingMessage } from "@TenshiJS/utils/logsUtils";
import { Language } from "@TenshiJS/i18n/Languages";
import { languageOfPerson } from "@TenshiJS/i18n/PersonLanguage";
import { pickVersion, versionsOf } from "@TenshiJS/builtin/notification/utils/NotificationVersions";

// The variables of a notification as the strings the catalog needs
function stringVariables(variables: Record<string, unknown>): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(variables)) {
        if (value !== undefined && value !== null) result[key] = String(value);
    }
    return result;
}

/**
 * Sends the email of a notification (when it has one) and stores it for the user, on the channels the receiver allows (preferences).
 * [userNotifications] is { notification (its code), user_receive, user_send?, payload?... }: the texts it does not give are the ones
 * of the version in the language of the receiver. [language] forces a language (the test of one version).
 */
export async function sendEmailAndUserNotification(userNotifications: any, variables: any, language: Language | null = null): Promise<UserNotification | null> {
    // Repositories to retrieve User, and create UserNotification
    const repositoryUser = await new GenericRepository(User);
    const repositoryUserNotification = await new GenericRepository(UserNotification);

    // The relations may come as their key ("WELCOME", a user id) or as objects ({ code }, { id })
    const notificationCode = typeof userNotifications.notification === "object" && userNotifications.notification !== null
        ? userNotifications.notification.code : userNotifications.notification;
    const receiverId = typeof userNotifications.user_receive === "object" && userNotifications.user_receive !== null
        ? userNotifications.user_receive.id : userNotifications.user_receive;
    const senderId = typeof userNotifications.user_send === "object" && userNotifications.user_send !== null
        ? userNotifications.user_send.id : userNotifications.user_send;

    // The preferences of the receiver: the channels of this kind of notification and the language
    // (GET/PUT /me/preferences, key notification_channels; "*" covers every other kind)
    const preferences = new PreferenceService();
    const receiver = receiverId ? String(receiverId) : null;
    const emailAllowed = receiver ? await preferences.allowsChannel(receiver, String(notificationCode ?? ""), "email") : true;
    const inAppAllowed = receiver ? await preferences.allowsChannel(receiver, String(notificationCode ?? ""), "in_app") : true;

    // The user who receives it, its language, and the version of the template in that language
    const user: User | null = receiver ? (await repositoryUser.findById(receiverId, true)) ?? null : null;
    const reads = language ?? languageOfPerson(receiver ? await preferences.languageOf(receiver) : null, user?.language);
    const code = String(notificationCode ?? "");
    const notification = pickVersion((await versionsOf([code])).get(code), reads);
    if (notification === null && (userNotifications.subject ?? null) === null) {
        debuggingMessage(`No notification with the code "${code}" (or it was deleted) and no texts of the caller: nothing is sent.`);
        return null;
    }

    // Check if the notification exists and is configured to send an email (and the user wants emails of it)
    if (notification && notification.required_send_email && emailAllowed && user) {
        // Determine if the message should be pulled from a localized JSON template
        const useJsonTemplate = notification.text_from_email_message_json;

        // Set which email template to use, just use the name without .html extension
        const template = notification.email_template ?? ConstTemplate.GENERIC_TEMPLATE_EMAIL;

        // Get the subject based on JSON keys if acronymous is defined, otherwise use default notification subject
        const subject = useJsonTemplate && userNotifications.acronymous
            ? getMessageEmail(userNotifications.acronymous, reads, "Subject")
            : notification.subject;

        // Get the email body content from JSON message file or use default message
        const bodyContent = useJsonTemplate && userNotifications.acronymous
            ? getMessageEmail(userNotifications.acronymous, reads, "EmailMessage")
            : notification.email_message;

        // Get the email title (for template variable use)
        const title = useJsonTemplate && userNotifications.acronymous
            ? getMessageEmail(userNotifications.acronymous, reads, "Title")
            : notification.subject;

        // Merge required variables into the template rendering context,
        // ensuring these keys always override external ones
        variables = {
            userName: `${user.first_name ?? ""} ${user.last_name ?? ""}`.trim(),
            emailSubject: title,
            emailContent: bodyContent,
            ...variables,
        };

        // Render the final HTML email using the selected template and variables
        // An email of the catalog (the default "notificationEmail", with the design of the brand) or, for a
        // project's own HTML file in tenshi/templates, the plain variable replacement of before
        const rendered = emailDefinition(template) ? renderEmail(template, reads, stringVariables(variables)) : null;
        const htmlBody = rendered ? rendered.html : getEmailTemplate(template, reads, variables);

        // Send the email to the user who receives the notification
        const emailService = EmailService.getInstance();
        await emailService.sendEmail({
            toMail: user.email,
            subject,
            message: htmlBody,
            attachments: [],
            ...(rendered ? { category: rendered.category } : {}),
        });
    }

    // The user turned off the in-app channel of this kind of notification: nothing is stored
    if (!inAppAllowed) {
        return null;
    }

    // Create and store the user notification in the database (the relations as objects, the way
    // TypeORM saves a ManyToOne; "acronymous" is not a column). The texts the caller does not give come from the version
    const { acronymous, ...row } = userNotifications;
    const texts = notification === null ? {} : {
        subject: row.subject ?? notification.subject,
        email_message: row.email_message ?? notification.email_message,
        another_message: row.another_message ?? notification.another_message ?? "",
        notification_message: row.notification_message ?? notification.notification_message ?? "",
    };
    const userNotificationAdded: UserNotification = await repositoryUserNotification.add({
        ...row,
        ...texts,
        notification: notificationCode ? { code: notificationCode } : null,
        user_receive: receiverId ? { id: receiverId } : null,
        user_send: senderId ? { id: senderId } : null,
    });
    return userNotificationAdded;
}
