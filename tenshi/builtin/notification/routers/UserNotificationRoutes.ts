import { requiredNamesOf } from "@TenshiJS/helpers/RequiredFields";
import { Request, Response, GenericRoutes,
         RequestHandler, RequestHandlerBuilder, FindManyOptions } from "@TenshiJS/modules/index";
import { default as UserNotificationController } from '@TenshiJS/builtin/notification/controllers/UserNotificationController';
import { UserNotificationDTO, requiredBodyListUserNotifications } from '@TenshiJS/builtin/notification/index';
import { USER_NOTIFICATION_LIST } from "@TenshiJS/generics/CoreListSpecs";

/** Permission module of the user notifications. */
export const USER_NOTIFICATION_MODULE = "USER_NOTIFICATION";

/**
 * The relations each route loads: the owner check reads user_receive.id, and the answer the
 * notification.
 */
const withRelations = (): FindManyOptions => ({ relations: { user_receive: true, user_send: true, notification: true } });

/** A CUSTOMER only reaches the notifications it received. */
const ownerOfNotification: Array<[string, string]> = [["CUSTOMER", "user_receive.id"]];

class UserNotificationRoutes extends GenericRoutes {
    constructor() {
        super(new UserNotificationController(), "/usernotification");
    }

    protected initializeRoutes() {
        this.router.get(`${this.getRouterName()}/get`, async (req: Request, res: Response) => {

            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UserNotificationDTO(req))
                                    .setMethod("getUserNotificationById")
                                    .isValidateRole(USER_NOTIFICATION_MODULE)
                                    .isLogicalDelete()
                                    .setFilters(withRelations())
                                    .setDynamicRoleValidationByEntityField(ownerOfNotification)
                                    .build();

            this.getController().getById(requestHandler);
        });


         this.router.get(`${this.getRouterName()}/get_all`, async (req: Request, res: Response) => {

            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UserNotificationDTO(req))
                                    .setMethod("getUserNotification")
                                    .setListQuery(USER_NOTIFICATION_LIST)
                                    .isValidateRole(USER_NOTIFICATION_MODULE)
                                    .isLogicalDelete()
                                    .setFilters({ ...withRelations(), order: { id: "DESC" } })
                                    .setDynamicRoleValidationByEntityField(ownerOfNotification)
                                    .build();

          this.getController().getAll(requestHandler);
        });

        // The bell of the front end: only the notifications of the user who calls (an admin too), never another user's
        this.router.get(`${this.getRouterName()}/mine`, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UserNotificationDTO(req))
                                    .setMethod("getMyUserNotifications")
                                    .isValidateRole(USER_NOTIFICATION_MODULE)
                                    .isLogicalDelete()
                                    .build();

            (this.getController() as UserNotificationController).mine(requestHandler);
        });

        this.router.get(`${this.getRouterName()}/unread_count`, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UserNotificationDTO(req))
                                    .setMethod("countMyUnreadUserNotifications")
                                    .isValidateRole(USER_NOTIFICATION_MODULE)
                                    .isLogicalDelete()
                                    .build();

            (this.getController() as UserNotificationController).unreadCount(requestHandler);
        });

        this.router.put(`${this.getRouterName()}/mark_read`, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UserNotificationDTO(req))
                                    .setMethod("markMyUserNotificationRead")
                                    .isValidateRole(USER_NOTIFICATION_MODULE)
                                    .isLogicalDelete()
                                    .build();

            (this.getController() as UserNotificationController).markMine(requestHandler);
        });

        this.router.put(`${this.getRouterName()}/read_all`, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UserNotificationDTO(req))
                                    .setMethod("markAllMyUserNotificationsRead")
                                    .isValidateRole(USER_NOTIFICATION_MODULE)
                                    .isRequireIdFromQueryParams(false)
                                    .build();

            (this.getController() as UserNotificationController).readAll(requestHandler);
        });

        this.router.post(`${this.getRouterName()}/add`, async (req: Request, res: Response) => {

            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UserNotificationDTO(req))
                                    .setMethod("insertUserNotification")
                                    .setRequiredFiles(requiredBodyListUserNotifications(req), requiredNamesOf(requiredBodyListUserNotifications))
                                    .isValidateRole(USER_NOTIFICATION_MODULE)
                                    .build();

            this.getController().insert(requestHandler);
        });

        this.router.put(`${this.getRouterName()}/is_read`, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UserNotificationDTO(req))
                                    .setMethod("updateUserNotification")
                                    .isValidateRole(USER_NOTIFICATION_MODULE)
                                    .isLogicalDelete()
                                    .setFilters(withRelations())
                                    .setDynamicRoleValidationByEntityField(ownerOfNotification)
                                    .build();

            this.getController().update(requestHandler);
        });

        this.router.delete(`${this.getRouterName()}/delete`, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UserNotificationDTO(req))
                                    .setMethod("deleteUserNotification")
                                    .isValidateRole(USER_NOTIFICATION_MODULE)
                                    .isLogicalDelete()
                                    .setFilters(withRelations())
                                    .setDynamicRoleValidationByEntityField(ownerOfNotification)
                                    .build();

            this.getController().delete(requestHandler);
        });
    }
}

export default UserNotificationRoutes;
