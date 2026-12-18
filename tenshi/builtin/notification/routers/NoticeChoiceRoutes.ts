import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import NoticeChoiceController from "@TenshiJS/builtin/notification/controllers/NoticeChoiceController";

/** The answer of both routes, as the documentation shows it. */
const EXAMPLE = {
    topics: [
        { key: "security", name: "Security", description: "Your password, your email and the second step of your sign-in.", email: { on: true, fixed: true }, in_app: null },
        { key: "payments", name: "Payments", description: "A charge that failed, a refund, and a bank transfer approved or rejected.",
          email: { on: false, fixed: false }, in_app: { on: true, fixed: true } },
    ],
};

/**
 * 3.2.1: the notices the logged-in person receives (JWT; its own data, no permission module):
 *
 *   GET /me/notices                                              its topics, with what it chose for each channel
 *   PUT /me/notices { topics: { payments: { email: false } } }
 */
class NoticeChoiceRoutes extends GenericRoutes {
    constructor() {
        super(new NoticeChoiceController(), "/me/notices");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).build();
    }

    protected initializeRoutes() {
        const controller = () => this.getController() as NoticeChoiceController;
        this.describe("get", this.getRouterName(), {
            summary: "The notices I receive, by topic",
            description: "3.2.1: only the topics that may reach me (who does not pay has no payments; the ones of the platform are for its people), " +
                "with the name and the description in the language of Accept-Language. fixed: nobody can turn that channel off; null: its " +
                "notices never use it. Each code can still be set apart with notification_channels of PUT /me/preferences.",
            responseExample: EXAMPLE,
        });
        this.describe("put", this.getRouterName(), {
            summary: "Choose which notices I receive (only the topics and channels sent change)",
            description: "400 for a topic that is not mine, for a channel it does not use and for turning off one that is fixed. The answer is every topic after the change.",
            body: {
                type: "object", required: ["topics"], properties: {
                    topics: {
                        type: "object", minProperties: 1, description: "The key of each topic -> its channels (true or false)",
                        additionalProperties: { type: "object", minProperties: 1, properties: { email: { type: "boolean" }, in_app: { type: "boolean" } } },
                    },
                },
            },
            example: { topics: { payments: { email: false } } },
            responseExample: EXAMPLE,
        });
        this.router.get(this.getRouterName(), (req: Request, res: Response) => controller().getMine(this.handler(req, res, "getMyNotices")));
        this.router.put(this.getRouterName(), (req: Request, res: Response) => controller().updateMine(this.handler(req, res, "updateMyNotices")));
    }
}

export default NoticeChoiceRoutes;
