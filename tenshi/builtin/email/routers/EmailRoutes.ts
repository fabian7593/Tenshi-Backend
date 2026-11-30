import { getUrlParam } from "@TenshiJS/utils/generalUtils";

import { Request, Response, GenericRoutes,
         RequestHandler, RequestHandlerBuilder,
         FindManyOptions } from "@TenshiJS/modules/index";
import { EmailController } from '@TenshiJS/builtin/email/index';
import { AccountStatusEnum } from "@TenshiJS/enums/AccountStatusEnum";

/**
 * The filters of send_email_all_users, from the query string (?gender=&country_code=&role=&first_name=&last_name=).
 * Only active accounts receive it. (Before 2.0 the filters used names that are not columns of users,
 * such as countryIsoCode or firstName, and a missing filter became "= NULL": the route always failed.)
 */
function recipientFilters(req: Request): FindManyOptions {
    const where: Record<string, unknown> = { account_status: AccountStatusEnum.Active, is_active_from_email: 1 };
    const filters: Array<[string, string]> = [
        ["gender", "gender"], ["country_code", "country_iso_code"], ["role", "role_code"],
        ["first_name", "first_name"], ["last_name", "last_name"],
    ];
    for (const [param, column] of filters) {
        const value = getUrlParam(param, req);
        if (value !== "") where[column] = value;
    }
    return { where };
}

class EmailRoutes extends GenericRoutes {
    constructor() {
        super(new EmailController(), "/email");
    }

    /**
     * Initializes the routes for the email module.
     *
     * @private
     */
    protected initializeRoutes() {
        // Route for sending a single email to a specific user
        this.router.post(`${this.getRouterName()}/send_email`, async (req: Request, res: Response) => {


            // List of required fields in the request body
            const requiredBodyList: Array<string> = [
                req.body.email,
                req.body.subject,
                req.body.body_message
            ];

            // Create a request handler object with the necessary data
            const requestHandler: RequestHandler = new RequestHandlerBuilder(res, req)
                .setMethod("sendEmail") // Set the method to be executed
                .setRequiredFiles(requiredBodyList) // Set the required fields in the request body
                .isValidateRole("SEND_MAIL") // Validate the role of the user
                .build(); // Build the request handler object

            // Execute the sendMail method of the EmailController with the request handler object
            (this.getController() as EmailController).sendMailController(requestHandler);
        });

        // Route for sending an email to every active user that matches the filters of the query
        this.router.post(`${this.getRouterName()}/send_email_all_users`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler = new RequestHandlerBuilder(res, req)
                .setMethod("send_email_all_users")
                .setRequiredFiles([req.body?.subject, req.body?.body_message])
                .isValidateRole("SEND_MAIL")
                .isLogicalDelete()
                .setFilters(recipientFilters(req))
                .build();

            (this.getController() as EmailController).sendMailByFilters(requestHandler);
        });
    }

}
export default EmailRoutes;
