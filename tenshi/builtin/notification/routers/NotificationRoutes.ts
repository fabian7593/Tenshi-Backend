import { requiredNamesOf } from "@TenshiJS/helpers/RequiredFields";
/*
    The routes of the notification module: the CRUD of notification templates, also by code.
*/
import { Request, Response, GenericRoutes,
        RequestHandler, RequestHandlerBuilder } from "@TenshiJS/modules/index";

import { NotificationDTO, NotificationController, requiredBodyListNotifications, regexValidationList } from '@TenshiJS/builtin/notification/index';
import { config } from "@TenshiJS/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import { NOTIFICATION_LIST } from "@TenshiJS/generics/CoreListSpecs";

class NotificationRoutes extends GenericRoutes {
    constructor() {
        super(new NotificationController());
    }

    protected initializeRoutes() {
        this.router.get(`${this.getRouterName()}/get`, async (req: Request, res: Response) => {
  
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new NotificationDTO(req))
                                    .setMethod("getNotificationById")
                                    .isValidateRole("NOTIFICATION")
                                    .isLogicalDelete()
                                    .build();
        
            this.getController().getById(requestHandler);
        });
        
        this.router.get(`${this.getRouterName()}/get_by_code`, async (req: Request, res: Response) => {
          
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new NotificationDTO(req))
                                    .setMethod("getNotificationByCode")
                                    .isValidateRole("NOTIFICATION")
                                    .isLogicalDelete()
                                    .build();
        
            this.getController().getByCode(requestHandler);
        });
        
        this.router.get(`${this.getRouterName()}/get_all`, async (req: Request, res: Response) => {
        
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new NotificationDTO(req))
                                    .setMethod("getNotifications")
                                    .setListQuery(NOTIFICATION_LIST)
                                    .isValidateRole("NOTIFICATION")
                                    .isLogicalDelete()
                                    .build();
        
            this.getController().getAll(requestHandler);
        });
        
        this.router.post(`${this.getRouterName()}/add`, async (req: Request, res: Response) => {
        
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new NotificationDTO(req))
                                    .setMethod("insertNotification")
                                    .setRequiredFiles(requiredBodyListNotifications(req), requiredNamesOf(requiredBodyListNotifications))
                                    .setRegexValidation(regexValidationList(req))
                                    .isValidateRole("NOTIFICATION")
                                    .build();
        
            this.getController().insert(requestHandler);
        });
        
        // "Send me a test": the notification goes to the user who calls (needs the permission to edit notifications)
        const testLimit = routeRateLimit("notification-test", () => config.NOTIFICATIONS.TEST_RATE_LIMIT);
        this.router.post(`${this.getRouterName()}/send_test`, testLimit, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new NotificationDTO(req))
                                    .setMethod("sendTestNotification")
                                    .setRequiredFiles([req.body?.code], ["code"])
                                    .isValidateRole("NOTIFICATION")
                                    .isRequireIdFromQueryParams(false)
                                    .build();

            (this.getController() as NotificationController).sendTest(requestHandler);
        });

        this.router.put(`${this.getRouterName()}/edit`,  async (req: Request, res: Response) => {
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new NotificationDTO(req))
                                    .setMethod("updateNotification")
                                    .isValidateRole("NOTIFICATION")
                                    .isLogicalDelete()
                                    .build();
        
            this.getController().update(requestHandler);
        });
        
        
        this.router.delete(`${this.getRouterName()}/delete`, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new NotificationDTO(req))
                                    .setMethod("deleteNotification")
                                    .isValidateRole("NOTIFICATION")
                                    .isLogicalDelete()
                                    .build();
        
            this.getController().delete(requestHandler);
        });
    }
}

export default NotificationRoutes;