import { GenericRepository, GenericController, RequestHandler } from "@TenshiJS/modules/index";
import { UserNotification, Notification, UserNotificationDTO } from "@TenshiJS/builtin/notification/index";
import { ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { jwtUserId } from "@TenshiJS/generics/Controller/GenericController";

/*
    The notifications of each user (table user_notifications).

    The routes load the relations (user_receive, user_send, notification) through their filters, so
    the owner check of the dynamic role (CUSTOMER: user_receive.id = the user of the JWT) can read
    them. The answers carry only the ids of the users, never their rows.
*/
export default  class UserNotificationController extends GenericController{

    constructor() {
        super(UserNotification);
    }

    /**
     * POST /usernotification/add { user_receive_id, notification_code, ... }. The texts that are not
     * sent come from the notification (before 2.0 the insert failed: those columns are NOT NULL).
     */
    async insert(reqHandler: RequestHandler): Promise<any> {
        return this.getService().insertService(reqHandler, async (jwtData, httpExec) => {
            try {
                const body = reqHandler.getAdapter().entityFromPostBody();
                const notification: Notification | null = await new GenericRepository(Notification).findByCode(body.notification?.code, true);
                if (!notification) {
                    return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                }
                body.subject = body.subject ?? notification.subject;
                body.email_message = body.email_message ?? notification.email_message;
                body.another_message = body.another_message ?? notification.another_message ?? "";
                body.notification_message = body.notification_message ?? notification.notification_message ?? "";

                const created = await this.getRepository().add(body);
                await this.getService().notifyCreated?.(reqHandler, created);
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(created), ConstHTTPRequest.INSERT_SUCCESS);
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        });
    }

    /** PUT /usernotification/is_read?id=: marks it as read (inside the scope of the route: the owner). */
    async update(reqHandler: RequestHandler): Promise<any>{
        return this.getService().updateService(reqHandler, async (jwtData, httpExec, id) => {
            if (id === null || id === undefined) {
                return httpExec.paramsError();
            }
            try{
                const changed = await this.updateAndNotify(reqHandler, id, { is_read: true });
                if (!changed?.after) {
                    return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                }
                // The row again with its relations (before 2.0 the notification was searched by an
                // undefined code, so the answer showed the first notification of the table)
                const updated: UserNotification = await this.getRepository().findById(id, reqHandler.getLogicalDelete(), reqHandler.getFilters());
                const response = (reqHandler.getAdapter() as UserNotificationDTO)
                    .entityToResponseCompleteInformation(updated ?? changed.after, updated?.notification ?? null);
                return httpExec.successAction(response, ConstHTTPRequest.UPDATE_SUCCESS);

            }catch(error : any){
                return await httpExec.databaseError(error, jwtUserId(jwtData),
                reqHandler.getMethod(), this.getControllerName());
            }
        });
     }
}
