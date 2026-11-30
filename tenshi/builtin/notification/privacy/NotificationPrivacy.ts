import { UserNotification } from "@TenshiJS/entity/UserNotification";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/*
    The notifications of a user (table user_notifications).

     - export: the notifications the user received and the ones the user sent;
     - erase: the received ones are deleted; in the ones the user sent to others, the sender becomes
       empty (the other person keeps their notification, without knowing who sent it).
*/
export const notificationPrivacyHandler: PrivacyHandler = {
    name: "notifications",

    async export({ userId, manager }) {
        const repository = manager.getRepository(UserNotification);
        const map = (rows: UserNotification[]) => rows.map(row => ({
            id: row.id, subject: row.subject, email_message: row.email_message, notification_message: row.notification_message,
            another_message: row.another_message, payload: row.payload, is_read: Boolean(row.is_read), created_date: row.created_date,
        }));
        const received = await repository.find({ where: { user_receive: { id: userId } } as any, order: { id: "ASC" } });
        const sent = await repository.find({ where: { user_send: { id: userId } } as any, order: { id: "ASC" } });
        return { received: map(received), sent: map(sent) };
    },

    async erase({ userId, manager }) {
        await manager.query("DELETE FROM user_notifications WHERE user_receive = ?", [userId]);
        await manager.query("UPDATE user_notifications SET user_send = NULL WHERE user_send = ?", [userId]);
    },
};
