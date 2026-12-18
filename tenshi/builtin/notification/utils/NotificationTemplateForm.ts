import ConfigManager from "@TenshiJS/config/ConfigManager";
import { AIFormDefinition, registerAIForm } from "@TenshiJS/ai/forms/AIForms";

/*
    3.1.12: "Complete with AI" in the screen of a new notification. The person describes the notice ("on Saturday the 14th
    from 2 to 4 a.m. the service is down") and the AI proposes its texts in every active language; the screen saves one
    notification per language with POST /notification/add, as always. Only who may create notifications uses it.
*/

/** The form, with the kinds of notification of the configuration (NOTIFICATIONS.TYPES). */
export function notificationTemplateForm(types: string[] = ConfigManager.getInstance().getConfig().NOTIFICATIONS?.TYPES ?? []): AIFormDefinition {
    return {
        key: "notification.template",
        module: "notification",
        permission: "notification.create",
        platform: true,
        description: "A notification of the application to its users: the subject, the text in the app, the text of the email and the text "
            + "of its button. Clear and short, in the tone of a product that respects its users.",
        fields: [
            { name: "subject", type: "text", maxLength: 100, translatable: true, description: "The subject: what happens, in a few words" },
            { name: "notification_message", type: "long_text", maxLength: 800, translatable: true,
              description: "The text shown in the app: what happens, when, and what the user should do, if anything" },
            { name: "email_message", type: "long_text", maxLength: 800, translatable: true,
              description: "The text of the email: the same as the app, a little more complete" },
            { name: "action_text", type: "text", maxLength: 40, translatable: true,
              description: "The text of the button of the notification (\"See the details\"), or null when it needs none" },
            { name: "type", type: "choice", options: types.length > 0 ? types : ["GENERAL"], description: "The kind of notification" },
            { name: "required_send_email", type: "boolean", description: "Whether it must also go by email (true for what the user must not miss)" },
        ],
    };
}

/** Registered when the module loads (the AI offers it only while the modules notification and ai are on). */
export function registerNotificationForms(): void {
    registerAIForm(notificationTemplateForm());
}
