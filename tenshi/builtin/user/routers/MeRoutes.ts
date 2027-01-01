import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import MeController from "@TenshiJS/builtin/user/controllers/MeController";
import { regexFieldSchema } from "@TenshiJS/openapi/RegexSchema";
import { ConstRegex } from "@TenshiJS/consts/Const";
import { passwordMaxLength } from "@TenshiJS/helpers/CredentialRules";
import { config } from "@TenshiJS/index";

/**
 * The account of the logged-in user (any JWT, no permission: the work is always on the user of the
 * token, and an id of the body or of the URL is ignored). /user/* is for managing other accounts.
 *
 *   GET  /me/profile      the profile (what can be edited and what can only be read)
 *   PUT  /me/profile      { first_name, last_name, phone_number, language, profile_picture_url } (any of them)
 *   POST /me/password     { current_password, new_password }: the other sessions end, this one goes on
 *
 *   POST /me/email         { new_email, current_password }: a link goes to the new address; the email changes when it is opened
 *   DELETE /me/email       cancels the pending change
 *   GET  /me/email/confirm/:token   the link of that email (public)
 *
 * The email, the role, the status and everything of the security are never read from the body of
 * /me/profile: the email has its own route (POST /me/email).
 */
class MeRoutes extends GenericRoutes {
    constructor() {
        super(new MeController(), "/me");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).build();
    }

    protected initializeRoutes() {
        const controller = () => this.getController() as MeController;
        const profile = `${this.getRouterName()}/profile`;
        const password = `${this.getRouterName()}/password`;

        this.router.get(profile, (req: Request, res: Response) => controller().getProfile(this.handler(req, res, "getProfile")));
        this.router.put(profile, (req: Request, res: Response) => controller().updateProfile(this.handler(req, res, "updateProfile")));
        const email = `${this.getRouterName()}/email`;
        this.router.post(email, (req: Request, res: Response) => controller().requestEmailChange(this.handler(req, res, "requestEmailChange")));
        this.router.delete(email, (req: Request, res: Response) => controller().cancelEmailChange(this.handler(req, res, "cancelEmailChange")));
        // The link of the email: no JWT and no API key (the token of the link is the proof; see SECURITY_ROUTES_WITHOUT_JWT)
        this.router.get(`${email}/confirm/:token`, (req: Request, res: Response) => controller().confirmEmailChange(this.handler(req, res, "confirmEmailChange")));
        this.router.post(password, (req: Request, res: Response) => controller().changePassword(this.handler(req, res, "changePassword")));

        const profileSchema = {
            type: "object",
            properties: {
                id: { type: "string" }, first_name: { type: "string" }, last_name: { type: "string" }, full_name: { type: "string" },
                email: { type: "string", format: "email" }, user_name: { type: ["string", "null"] },
                phone_number: { type: ["string", "null"] }, language: { type: "string" },
                profile_picture_url: { type: ["string", "null"] }, role: { type: "string" }, account_status: { type: "string" },
                email_status: { type: "string", enum: ["ok", "unsubscribed", "bounced", "complained"] },
                news_emails: { type: "boolean", description: "true when the user receives the emails of news (email_status ok and, with EMAIL.NEWSLETTER on, their yes)" },
                pending_email: { type: ["string", "null"], description: "The new email that waits for its link (POST /me/email), or null" },
            },
        };
        const profileExample = {
            id: "42", first_name: "Example", last_name: "Owner", full_name: "Example Owner", email: "owner@example.com", user_name: null,
            phone_number: "+506 5555 0000", language: "es", profile_picture_url: "https://example.com/avatars/ana.png",
            role: "CUSTOMER", account_status: "active", email_status: "ok", news_emails: true, pending_email: null,
        };

        this.describe("get", profile, {
            summary: "My profile",
            description: "The profile of the user of the token. Any JWT works: it needs no permission. email, user_name, role and account_status are read only.",
            response: profileSchema,
            responseExample: profileExample,
        });
        this.describe("put", profile, {
            summary: "Edit my profile",
            description: "Edits the user of the token; an id in the body or the URL is ignored. Send any of the fields: first_name, last_name, phone_number, language, profile_picture_url (an http(s) URL or a path of this server) and news_emails (true or false: whether you receive the emails of news; turning it on is refused with 409 data { reason: \"email_undeliverable\" } when the address bounced or marked an email as spam). " +
                "An empty text clears phone_number and profile_picture_url. The email, the role, the status and everything of the security are ignored if sent. " +
                "A field that is not valid answers 400 with data { field }; a body without any field answers 400. The answer is the profile after the change.",
            body: {
                type: "object",
                properties: {
                    first_name: { type: "string", maxLength: 250 }, last_name: { type: "string", maxLength: 250 },
                    phone_number: { type: ["string", "null"], maxLength: 250 }, language: { type: "string", maxLength: 10 },
                    profile_picture_url: { type: ["string", "null"], maxLength: 500 },
                    news_emails: { type: "boolean" },
                },
            },
            example: { first_name: "Example", last_name: "Owner", phone_number: "+506 5555 0000", language: "es" },
            response: profileSchema,
            responseExample: profileExample,
        });
        this.describe("post", password, {
            summary: "Change my password",
            description: "Needs the current password. A wrong one answers 400 and counts for the lock of the account like a wrong password of the login (429 with Retry-After while it is locked). " +
                "The new password follows the same policy as the register (GET /auth/password-policy): a password that fails it answers 400 with data { field: \"password\", rules: [...] }, " +
                "and it cannot be the current one. On success the other sessions of the user end (their tokens stop at once), this session goes on, " +
                "a \"forgot password\" link sent before stops working, and an email tells the owner that the password changed. An account without a password (social login only) uses the forgot password flow.",
            body: {
                type: "object", required: ["current_password", "new_password"],
                properties: {
                    current_password: { type: "string", maxLength: passwordMaxLength(config) },
                    new_password: regexFieldSchema(ConstRegex.PASSWORD_REQUIRED_REGEX),
                },
            },
            example: { current_password: "{{password}}", new_password: "{{new_password}}" },
        });
        this.describe("post", email, {
            summary: "Change my email (step 1: ask)",
            description: "Needs the current password (a wrong one answers 400 data { reason: \"current_password_wrong\" } and counts for the lock like the login). The new address must be a valid email (400 data { field: \"new_email\", reason: \"invalid_email\" }), " +
                "different from the current one (400 data { reason: \"same_as_current_email\" }) and not in use (409 data { reason: \"email_in_use\" }). " +
                "The email does not change yet: a single-use link, valid AUTH.EMAIL_CHANGE_TTL_MINUTES minutes and stored only as a hash, goes to the NEW address, and a notice goes to the OLD one. A second request replaces the first. " +
                "GET /me/profile shows the waiting address as pending_email.",
            body: { type: "object", required: ["new_email", "current_password"], properties: { new_email: { type: "string", format: "email", maxLength: 250 }, current_password: { type: "string", maxLength: passwordMaxLength(config) } } },
            example: { new_email: "ana.new@example.com", current_password: "{{password}}" },
            response: { type: "object", properties: { pending_email: { type: "string", format: "email" } } },
            responseExample: { pending_email: "ana.new@example.com" },
        });
        this.describe("delete", email, {
            summary: "Cancel my pending email change",
            description: "Clears the address that waits for its link (pending_email) and its token, so the link sent to it stops working. It answers 200 with pending_email null also when there was nothing pending.",
            response: { type: "object", properties: { pending_email: { type: ["string", "null"] } } },
            responseExample: { pending_email: null },
        });
        this.describe("get", `${email}/confirm/:token`, {
            summary: "Change my email (step 2: the link of the email)",
            description: "Public (no JWT, no API key): the link that arrives at the new address. It works once. It changes the email, closes EVERY session of the account (log in again with the new email), clears the old reset and activation links, " +
                "tells the old address and writes the security event user.email_changed. A wrong, used or expired link answers 401 data { reason: \"link_invalid\" }; an address taken meanwhile answers 409 data { reason: \"email_in_use\" }.",
        });
    }
}

export default MeRoutes;
