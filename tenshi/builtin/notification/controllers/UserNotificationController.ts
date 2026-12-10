import { GenericRepository, GenericController, RequestHandler } from "@TenshiJS/modules/index";
import { UserNotification, Notification, UserNotificationDTO } from "@TenshiJS/builtin/notification/index";
import { ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { jwtUserId } from "@TenshiJS/generics/Controller/GenericController";
import { pickVersion, versionsOf } from "@TenshiJS/builtin/notification/utils/NotificationVersions";
import { actionOf } from "@TenshiJS/builtin/notification/utils/NotificationAction";
import { defaultLanguage, languageOfUser } from "@TenshiJS/i18n/PersonLanguage";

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
                // The version of the template in the language of who receives it
                const code = String(body.notification?.code ?? "");
                const versions = (await versionsOf([code])).get(code);
                const notification = pickVersion(versions, await languageOfUser(String(body.user_receive?.id ?? "")));
                if (!notification) {
                    return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                }
                if (notification.customized !== null && (!body.subject || !body.email_message)) {
                    // A notice of the system goes out when something happens, with its data: here its variables would go out as they are
                    return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS,
                        `${code} is a notice of the system: send subject and email_message, because its text needs data this request does not have`, { reason: "system_notification" });
                }
                body.subject = body.subject ?? notification.subject;
                body.email_message = body.email_message ?? notification.email_message;
                body.another_message = body.another_message ?? notification.another_message ?? "";
                body.notification_message = body.notification_message ?? (notification.customized === null ? notification.notification_message : body.subject) ?? "";

                const created = await this.getRepository().add(body);
                await this.getService().notifyCreated?.(reqHandler, created);
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(created), ConstHTTPRequest.INSERT_SUCCESS);
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        });
    }

    /** The conditions of "the notifications of the user who calls": never the ones of another user, whatever the role. */
    private ofCaller(userId: string, extra: Record<string, unknown> = {}): any {
        return { relations: { notification: true }, where: { user_receive: { id: userId }, ...extra }, order: { created_date: "DESC", id: "DESC" } };
    }

    /** The bell items of [rows], the notifications of the user [userId]: the button and the type come from the version in its language. */
    private async bellItems(rows: UserNotification[], userId: string): Promise<any[]> {
        const versions = await versionsOf(rows.map(row => row.notification?.code));
        const language = versions.size > 0 ? await languageOfUser(userId) : defaultLanguage();
        return rows.map(row => this.bellItem(row, pickVersion(versions.get(row.notification?.code ?? ""), language) ?? row.notification ?? null));
    }

    /** What the bell of the front end shows of one notification, sent with [template]. */
    private bellItem(row: UserNotification, template: Notification | null): any {
        return {
            id: row.id,
            notification_code: template?.code ?? null,
            type: template?.type ?? null,
            subject: row.subject,
            notification_message: row.notification_message || template?.notification_message || "",
            // The button of the template; a notice of the framework (billing, the plan, the custom domain) carries its own in the payload
            ...actionOf(template, row.payload),
            is_read: Boolean(row.is_read),
            created_date: row.created_date,
        };
    }

    /** GET /usernotification/mine: the notifications of the user who calls, newest first, paginated. */
    async mine(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getAllService(reqHandler, async (jwtData, httpExec, page, size) => {
            try {
                const options = this.ofCaller(String(jwtData.id));
                const rows: UserNotification[] = (await this.getRepository().findAll(true, options, page, size)) ?? [];
                const pagination = await this.getRepository().count(true, options, page, size);
                return httpExec.successAction(await this.bellItems(rows, String(jwtData.id)), ConstHTTPRequest.GET_ALL_SUCCESS, pagination);
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        });
    }

    /** GET /usernotification/unread_count: how many unread notifications the user who calls has. */
    async unreadCount(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getAllService(reqHandler, async (jwtData, httpExec, page, size) => {
            try {
                const pagination = await this.getRepository().count(true, this.ofCaller(String(jwtData.id), { is_read: false }), page, size);
                return httpExec.successAction({ unread: pagination?.total ?? 0 }, ConstHTTPRequest.GET_ALL_SUCCESS);
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        });
    }

    /** PUT /usernotification/mark_read?id=: marks one notification of the user who calls as read (another user's is a 404). */
    async markMine(reqHandler: RequestHandler): Promise<any> {
        return this.getService().updateService(reqHandler, async (jwtData, httpExec, id) => {
            if (id === null || id === undefined) {
                return httpExec.paramsError();
            }
            try {
                const own: UserNotification[] = (await this.getRepository().findAll(true, this.ofCaller(String(jwtData.id), { id }), 1, 1)) ?? [];
                if (own.length === 0) {
                    return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                }
                await this.updateAndNotify(reqHandler, id, { is_read: true });
                const [item] = await this.bellItems([{ ...own[0], is_read: true } as UserNotification], String(jwtData.id));
                return httpExec.successAction(item, ConstHTTPRequest.UPDATE_SUCCESS);
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        });
    }

    /** PUT /usernotification/read_all: marks every unread notification of the user who calls as read. */
    async readAll(reqHandler: RequestHandler): Promise<any> {
        return this.getService().updateService(reqHandler, async (jwtData, httpExec) => {
            try {
                const result = await (this.getRepository() as unknown as GenericRepository).getRepository().createQueryBuilder()
                    .update(UserNotification).set({ is_read: true })
                    .where("user_receive = :userId AND is_read = 0 AND is_deleted = 0", { userId: String(jwtData.id) }).execute();
                return httpExec.successAction({ marked: result.affected ?? 0 }, ConstHTTPRequest.UPDATE_SUCCESS);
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
                const code = updated?.notification?.code ?? null;
                const receiver = (updated?.user_receive as { id?: string } | undefined)?.id;
                const template = code === null ? null
                    : pickVersion((await versionsOf([code])).get(code), receiver ? await languageOfUser(String(receiver)) : defaultLanguage()) ?? updated.notification;
                const response = (reqHandler.getAdapter() as UserNotificationDTO).entityToResponseCompleteInformation(updated ?? changed.after, template);
                return httpExec.successAction(response, ConstHTTPRequest.UPDATE_SUCCESS);

            }catch(error : any){
                return await httpExec.databaseError(error, jwtUserId(jwtData),
                reqHandler.getMethod(), this.getControllerName());
            }
        });
     }
}
