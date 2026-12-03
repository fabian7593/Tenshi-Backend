import { GenericController, RequestHandler } from "@TenshiJS/modules/index";
import { Notification } from "@TenshiJS/entity/Notification";
import { config } from "@TenshiJS/index";
import { ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { jwtUserId } from "@TenshiJS/generics/Controller/GenericController";
import { PreferenceService } from "@TenshiJS/preferences/PreferenceService";
import { sendEmailAndUserNotification } from "@TenshiJS/builtin/notification/utils/NotificationUtils";
import { runRequestTransaction } from "@TenshiJS/generics/RequestHandler/RequestTransaction";

/** Why a notification request is refused: goes to the client in data.reason, with data.field when a field is to blame. */
export type NotificationRefusal = "invalid_type" | "code_immutable" | "system_notification";

/**
 * The notification templates (table notifications) with the rules of 2.1:
 *  - the type must be one of NOTIFICATIONS.TYPES (create and edit);
 *  - the code never changes after it was created (sending the same code is fine);
 *  - the notifications of the system (is_system = 1) cannot be deleted, their texts can be edited.
 */
export default class NotificationController extends GenericController {

    constructor() {
        super(Notification);
    }

    /** The 400 answer of a refused request. */
    private refuse(httpExec: any, reason: NotificationRefusal, field: string | null, message: string) {
        const data = field === null ? { reason } : { reason, field };
        return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, message, data);
    }

    /** Whether [type] is allowed: absent is fine (create uses the default, edit keeps the value). */
    private typeIsInvalid(type: unknown): boolean {
        return type !== undefined && type !== null && !config.NOTIFICATIONS.TYPES.includes(String(type));
    }

    async insert(reqHandler: RequestHandler): Promise<any> {
        return runRequestTransaction(reqHandler, () => this.getService().insertService(reqHandler, async (jwtData, httpExec, body) => {
            if (this.typeIsInvalid(body.type)) {
                return this.refuse(httpExec, "invalid_type", "type", "type must be one of: " + config.NOTIFICATIONS.TYPES.join(", "));
            }
            try {
                const created = await this.getRepository().add(body);
                await this.getService().notifyCreated?.(reqHandler, created);
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(created), this.codeResponse(reqHandler, ConstHTTPRequest.INSERT_SUCCESS));
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        }));
    }

    async update(reqHandler: RequestHandler): Promise<any> {
        return runRequestTransaction(reqHandler, () => this.getService().updateService(reqHandler, async (jwtData, httpExec, id) => {
            if (id === null || id === undefined) {
                return httpExec.paramsError();
            }
            const body = reqHandler.getAdapter().entityFromPutBody() as Notification;
            try {
                if (this.typeIsInvalid(body.type)) {
                    return this.refuse(httpExec, "invalid_type", "type", "type must be one of: " + config.NOTIFICATIONS.TYPES.join(", "));
                }
                const current: Notification | null = await this.getRepository().findById(id, reqHandler.getLogicalDelete(), reqHandler.getFilters());
                if (!current) {
                    return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                }
                if (body.code !== undefined && body.code !== null && body.code !== current.code) {
                    return this.refuse(httpExec, "code_immutable", "code", "The code of a notification cannot change after it was created");
                }
                const changed = await this.updateAndNotify(reqHandler, id, body);
                if (!changed?.after) {
                    return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                }
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(changed.after), this.codeResponse(reqHandler, ConstHTTPRequest.UPDATE_SUCCESS));
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        }));
    }

    /**
     * POST /notification/send_test { code }: sends that notification to the user who calls, on the channels the user has
     * (the email when the notification sends one and the user allows it, and the in-app list). Answers the channels used.
     */
    async sendTest(reqHandler: RequestHandler): Promise<any> {
        return this.getService().updateService(reqHandler, async (jwtData, httpExec) => {
            const code = reqHandler.getRequest().body?.code;
            if (typeof code !== "string" || code.trim() === "") {
                return httpExec.paramsError();
            }
            try {
                const notification: Notification | null = await this.getRepository().findByCode(code, true);
                if (!notification) {
                    return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                }
                const userId = String(jwtData.id);
                const preferences = new PreferenceService();
                const emailAllowed = await preferences.allowsChannel(userId, notification.code, "email");
                const stored = await sendEmailAndUserNotification({
                    notification: { code: notification.code }, user_receive: { id: userId }, user_send: null,
                    subject: notification.subject, email_message: notification.email_message,
                    another_message: notification.another_message ?? "", notification_message: notification.notification_message ?? "",
                }, {});
                const channels: string[] = [];
                if (notification.required_send_email && emailAllowed) channels.push("email");
                if (stored !== null) channels.push("in_app");
                return httpExec.successAction({ code: notification.code, channels }, ConstHTTPRequest.INSERT_SUCCESS);
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        });
    }

    async delete(reqHandler: RequestHandler): Promise<any> {
        return runRequestTransaction(reqHandler, () => this.getService().deleteService(reqHandler, async (jwtData, httpExec, id) => {
            try {
                const current: Notification | null = await this.getRepository().findById(id, reqHandler.getLogicalDelete(), reqHandler.getFilters());
                if (current && current.is_system) {
                    return this.refuse(httpExec, "system_notification", null, "A notification of the system cannot be deleted");
                }
                const deleted = reqHandler.getLogicalDelete()
                    ? await this.getRepository().logicalRemove(id, reqHandler.getFilters())
                    : await this.getRepository().remove(id, reqHandler.getFilters());
                if (deleted === null || deleted === undefined) {
                    return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                }
                await this.getService().notifyDeleted?.(reqHandler, deleted, reqHandler.getLogicalDelete());
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(deleted), this.codeResponse(reqHandler, ConstHTTPRequest.DELETE_SUCCESS));
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        }));
    }
}
