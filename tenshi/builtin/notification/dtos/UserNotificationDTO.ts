
import {  Request, IAdapterFromBody } from "@TenshiJS/modules/index";
import { Notification, UserNotification } from '@TenshiJS/builtin/notification/index';
import { actionOf } from '@TenshiJS/builtin/notification/utils/NotificationAction';

/** The id of a relation (a loaded user, or the id itself), never the whole row (it has the password hash). */
function relationId(value: any): string | null {
    if (value === null || value === undefined) return null;
    return typeof value === "object" ? (value.id ?? null) : String(value);
}

/** The code of the notification relation (loaded or not). */
function notificationCode(value: any): string | null {
    if (value === null || value === undefined) return null;
    return typeof value === "object" ? (value.code ?? null) : String(value);
}

export default  class UserNotificationDTO implements IAdapterFromBody{
    req: Request;


    constructor(req: Request) {
        this.req = req;
    }


    /**
     * The row of the body. The relations are written as objects ({ id } / { code }), the way TypeORM
     * saves a ManyToOne; the texts left out are filled by the controller from the notification.
     */
    private getEntity(isCreating: boolean): any {
        const body = this.req.body ?? {};
        const userNotification: Record<string, any> = {
            user_send : body.user_send_id ? { id: body.user_send_id } : null,
            user_receive : body.user_receive_id ? { id: body.user_receive_id } : undefined,
            notification : body.notification_code ? { code: body.notification_code } : undefined,
            is_read : body.is_read ?? false,
            is_deleted : false,
            subject: body.subject,
            payload: body.payload ?? null,
            another_message: body.another_message,
            email_message: body.email_message,
            notification_message: body.notification_message,
        };

        if (isCreating) {
            userNotification.created_date = new Date();
        }

        return userNotification;
    }

    // POST
    entityFromPostBody(): any {
        return this.getEntity(true);
    }

    // PUT
    entityFromPutBody(): any {
        return this.getEntity(false);
    }

    entityToResponse(entity: UserNotification) : any{
        return  {
            id : entity.id,
            user_send: relationId(entity.user_send),
            user_receive: relationId(entity.user_receive),
            notification: notificationCode(entity.notification),
            payload: entity.payload,
            subject: entity.subject,
            another_message: entity.another_message,
            email_message: entity.email_message,
            notification_message: entity.notification_message,
            is_read: Boolean(entity.is_read),
            created_date: entity.created_date
        };
    }




    entityToResponseCompleteInformation(entity: UserNotification, notification: Notification | null) : any{

        return  {
            id : entity.id,
            user_send: relationId(entity.user_send),
            user_receive: relationId(entity.user_receive),
            code: notificationCode(entity.notification),
            is_read: Boolean(entity.is_read),
            type: notification?.type ?? null,
            email_message: entity.email_message ?? notification?.email_message ?? null,
            another_message: entity.another_message ?? notification?.another_message ?? null,
            notification_message: entity.notification_message ?? notification?.notification_message ?? null,
            subject: entity.subject ?? notification?.subject ?? null,
            action_url: actionOf(notification, entity.payload).action_url,
            created_date: entity.created_date,
        };
    }

    entitiesToResponse(entities: UserNotification[] | null): any {
        const response: any[] = [];

        if(entities != null){
            for (const entity of entities) {
                response.push(this.entityToResponse(entity));
            }
        }

        return response;
    }
}
