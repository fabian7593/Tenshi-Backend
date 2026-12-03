import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Notification } from "@TenshiJS/entity/Notification";
import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { debuggingMessage } from "@TenshiJS/utils/logsUtils";
import { sendEmailAndUserNotification } from "@TenshiJS/builtin/notification/utils/NotificationUtils";

/*
    Example of a notification "between endpoints": nobody calls the notification module when a user
    registers. The auth module publishes user.registered and this subscriber reacts.

    It runs in the background ("async"): the registration answers without waiting for it, and if it
    fails the registration is not affected (the error goes to the logs table).

    To turn it on, create a notification with the code WELCOME (POST /notification/add). Without it
    the subscriber does nothing. With required_send_email it also sends the email of the notification.
*/

/** The code of the notification sent to every new user. */
export const WELCOME_NOTIFICATION_CODE = "WELCOME";

export function registerWelcomeNotification(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("user.registered", async (event) => {
        if (ConfigManager.getInstance().getConfig().NOTIFICATIONS.WELCOME_ENABLED === false) return;
        const welcome: Notification | null = await new GenericRepository(Notification).findByCode(WELCOME_NOTIFICATION_CODE, true);
        if (!welcome) {
            debuggingMessage(`No notification with code ${WELCOME_NOTIFICATION_CODE}: no welcome notification for the new user.`);
            return;
        }
        await sendEmailAndUserNotification({
            notification: welcome.code,
            user_receive: event.userId,
            user_send: null,
            subject: welcome.subject,
            email_message: welcome.email_message,
            another_message: welcome.another_message ?? "",
            notification_message: welcome.notification_message ?? "",
            is_read: false,
            is_deleted: false,
            created_date: new Date(),
        }, {});
    }, { mode: "async", name: "notification:welcome" });
}
