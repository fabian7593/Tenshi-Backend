/*
    Sends a notification to a user by email and records it in the notifications of that user.
*/
import { ConstTemplate } from "@TenshiJS/consts/Const";
import { Notification } from "@TenshiJS/entity/Notification";
import { UserNotification } from "@TenshiJS/entity/UserNotification";
import { User } from "@TenshiJS/entity/User";
import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import EmailService from "@TenshiJS/services/EmailServices/EmailService";
import { getEmailTemplate, getMessageEmail } from "@TenshiJS/utils/htmlTemplateUtils";
import { PreferenceService } from "@TenshiJS/preferences/PreferenceService";
import { emailDefinition, renderEmail } from "@TenshiJS/services/EmailServices/EmailCatalog";

// The variables of a notification as the strings the catalog needs
function stringVariables(variables: Record<string, unknown>): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(variables)) {
        if (value !== undefined && value !== null) result[key] = String(value);
    }
    return result;
}

// Sends an email and stores a user notification, on the channels the receiver allows (preferences)
export async function sendEmailAndUserNotification(userNotifications: any, variables: any): Promise<UserNotification | null> {
    // Repositories to retrieve Notification, User, and create UserNotification
    const repositoryNotification = await new GenericRepository(Notification);
    const repositoryUser = await new GenericRepository(User);
    const repositoryUserNotification = await new GenericRepository(UserNotification);

    // The relations may come as their key ("WELCOME", a user id) or as objects ({ code }, { id })
    const notificationCode = typeof userNotifications.notification === "object" && userNotifications.notification !== null
        ? userNotifications.notification.code : userNotifications.notification;
    const receiverId = typeof userNotifications.user_receive === "object" && userNotifications.user_receive !== null
        ? userNotifications.user_receive.id : userNotifications.user_receive;
    const senderId = typeof userNotifications.user_send === "object" && userNotifications.user_send !== null
        ? userNotifications.user_send.id : userNotifications.user_send;

    // Fetch the notification configuration by code
    const notification: Notification = await repositoryNotification.findByCode(notificationCode, true);

    // The preferences of the receiver: the channels of this kind of notification and the language
    // (GET/PUT /me/preferences, key notification_channels; "*" covers every other kind)
    const preferences = new PreferenceService();
    const receiver = receiverId ? String(receiverId) : null;
    const emailAllowed = receiver ? await preferences.allowsChannel(receiver, String(notificationCode ?? ""), "email") : true;
    const inAppAllowed = receiver ? await preferences.allowsChannel(receiver, String(notificationCode ?? ""), "in_app") : true;

    // Check if the notification exists and is configured to send an email (and the user wants emails of it)
    if (notification && notification.required_send_email && emailAllowed) {
        // Get the user who will receive the notification
        const user: User | null = await repositoryUser.findById(receiverId, true);

        if (user) {
        // The language the user chose in its preferences wins over the one of the account
        user.language = (receiver ? await preferences.languageOf(receiver) : null) ?? user.language;
        // Determine if the message should be pulled from a localized JSON template
        const useJsonTemplate = notification.text_from_email_message_json;

        // Set which email template to use, just use the name without .html extension
        const template = notification.email_template ?? ConstTemplate.GENERIC_TEMPLATE_EMAIL;

        // Get the subject based on JSON keys if acronymous is defined, otherwise use default notification subject
        const subject = useJsonTemplate && userNotifications.acronymous
            ? getMessageEmail(userNotifications.acronymous, user.language!, "Subject")
            : notification.subject;

        // Get the email body content from JSON message file or use default message
        const bodyContent = useJsonTemplate && userNotifications.acronymous
            ? getMessageEmail(userNotifications.acronymous, user.language!, "EmailMessage")
            : notification.email_message;

        // Get the email title (for template variable use)
        const title = useJsonTemplate && userNotifications.acronymous
            ? getMessageEmail(userNotifications.acronymous, user.language!, "Title")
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
        const rendered = emailDefinition(template) ? renderEmail(template, user.language, stringVariables(variables)) : null;
        const htmlBody = rendered ? rendered.html : getEmailTemplate(template, user.language, variables);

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
    }

    // The user turned off the in-app channel of this kind of notification: nothing is stored
    if (!inAppAllowed) {
        return null;
    }

    // Create and store the user notification in the database (the relations as objects, the way
    // TypeORM saves a ManyToOne; "acronymous" is not a column)
    const { acronymous, ...row } = userNotifications;
    const userNotificationAdded: UserNotification = await repositoryUserNotification.add({
        ...row,
        notification: notificationCode ? { code: notificationCode } : null,
        user_receive: receiverId ? { id: receiverId } : null,
        user_send: senderId ? { id: senderId } : null,
    });
    return userNotificationAdded;
}