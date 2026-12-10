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
import { SUPPORTED_LANGUAGES } from "@TenshiJS/i18n/Languages";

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

        // The versions of a template, one per language
        this.router.get(`${this.getRouterName()}/versions`, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new NotificationDTO(req))
                                    .setMethod("getNotificationVersions")
                                    .isValidateRole("NOTIFICATION")
                                    .isLogicalDelete()
                                    .build();

            (this.getController() as NotificationController).versions(requestHandler);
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

        const base = this.getRouterName();
        const TEMPLATE = { $ref: "#/components/schemas/Notification" };
        const code = { type: "string", description: "The code of the notification, the same in every version" };
        const language = { type: "string", enum: [...SUPPORTED_LANGUAGES], description: "One of the active languages (PREFERENCES.LANGUAGES)" };
        this.describe("post", `${base}/add`, {
            summary: "Write a notification, or add its version in another language",
            description: "A new code makes a notification, in language (the default one when it is missing). A code that exists makes its version in another language: each " +
                         "person gets the version of its language, else the one of the default language, else the oldest. A new version takes type, required_send_email and " +
                         "email_template from the notification (they are the same in every version), and action_url when it is not sent. 409 version_exists when the " +
                         "code already has that language; 400 invalid_language when the language is not an active one.",
        });
        this.describe("put", `${base}/edit`, {
            summary: "Edit one version of a notification (?id=)",
            description: "Only the fields sent change. type, required_send_email and email_template change in every version of the notification. The code never changes.",
        });
        this.describe("delete", `${base}/delete`, {
            summary: "Delete one version of a notification (?id=)",
            description: "Deleting the last version deletes the notification. A notification of the system keeps at least one version (400 system_notification).",
        });
        this.describe("get", `${base}/get_by_code`, {
            summary: "A notification by its code, in one language",
            description: "With language, exactly that version (404 when it does not exist); without it, the version of the default language, else the oldest.",
            query: { code, language }, queryRequired: ["code"],
        });
        this.describe("get", `${base}/versions`, {
            summary: "Every version of a notification, the oldest first", query: { code }, queryRequired: ["code"],
            response: { type: "array", items: TEMPLATE },
        });
        this.describe("post", `${base}/send_test`, {
            summary: "Send me a test of a notification",
            description: "It goes to the user who calls, on the channels it has, in the version of its language; with language, in that version (404 when it does not exist).",
            body: { type: "object", required: ["code"], properties: { code, language } }, example: { code: "PASSWORD_CHANGED", language: "ja" },
            response: {
                type: "object", required: ["code", "language", "channels"],
                properties: { code, language: { type: "string", description: "The language of the version that was sent" },
                              channels: { type: "array", items: { type: "string", enum: ["email", "in_app"] }, description: "The channels it went out on" } },
            },
            responseExample: { code: "PASSWORD_CHANGED", language: "ja", channels: ["email", "in_app"] },
        });
    }
}

export default NotificationRoutes;