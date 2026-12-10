import ConfigManager from "@TenshiJS/config/ConfigManager";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { debuggingMessage } from "@TenshiJS/utils/logsUtils";
import { sendEmailAndUserNotification } from "@TenshiJS/builtin/notification/utils/NotificationUtils";
import { versionsOf } from "@TenshiJS/builtin/notification/utils/NotificationVersions";

/*
    Example of a notification "between endpoints": nobody calls the notification module when a user
    registers. The auth module publishes user.registered and this subscriber reacts.

    It runs in the background ("async"): the registration answers without waiting for it, and if it
    fails the registration is not affected (the error goes to the logs table).

    The migrations create the notification WELCOME, with a version in each language of Tenshi; without it the subscriber does
    nothing. With required_send_email it also sends the email of the notification.
*/

/** The code of the notification sent to every new user. */
export const WELCOME_NOTIFICATION_CODE = "WELCOME";

export function registerWelcomeNotification(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("user.registered", async (event) => {
        if (ConfigManager.getInstance().getConfig().NOTIFICATIONS.WELCOME_ENABLED === false) return;
        const welcome = (await versionsOf([WELCOME_NOTIFICATION_CODE])).get(WELCOME_NOTIFICATION_CODE) ?? [];
        if (welcome.length === 0) {
            debuggingMessage(`No notification with code ${WELCOME_NOTIFICATION_CODE}: no welcome notification for the new user.`);
            return;
        }
        // The texts come from the version in the language of the new user
        await sendEmailAndUserNotification({
            notification: WELCOME_NOTIFICATION_CODE,
            user_receive: event.userId,
            user_send: null,
            is_read: false,
            is_deleted: false,
            created_date: new Date(),
        }, {});
    }, { mode: "async", name: "notification:welcome" });
}
