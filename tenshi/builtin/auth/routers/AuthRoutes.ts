import { requiredNamesOf } from "@TenshiJS/helpers/RequiredFields";
/*
    The routes of the auth module (register, login, logout, refresh token, password recovery...): each one
    builds its RequestHandlerBuilder and calls the controller.
*/
import { Request, Response, 
    RequestHandler, RequestHandlerBuilder, 
     GenericRoutes } from "@TenshiJS/modules/index";
import {  UserDTO, AuthController, 
     regexValidationList, regexValidationLoginList, requiredBodyList,
     regexValidationRecoverUserAndPassList, requiredBodyRecoverUserAndPassList
   } from "@TenshiJS/builtin/auth/index";
import { ConstRegex } from "@TenshiJS/consts/Const";
import { regexFieldSchema } from "@TenshiJS/openapi/RegexSchema";
import { passwordMaxLength } from "@TenshiJS/helpers/CredentialRules";
import { config } from "@TenshiJS/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";

class AuthRoutes extends GenericRoutes {

/**
* Constructor for the UserRoutes class.
* This class is responsible for initializing the routes for the User module.
* It creates a new instance of the UserController class, passing in the User entity and
* UserRepository as parameters.
*/
constructor() {
   // Call the parent class constructor and pass in a new instance of the UserController
   // class, along with the User entity and UserRepository as parameters.
   super(new AuthController(), "/auth");
}

protected initializeRoutes() {
   // One password tried on many accounts never locks any of them: these routes have their own limit per client IP (3.1.27)
   const limit = routeRateLimit("sign-in", () => config.SERVER.SIGN_IN_RATE_LIMIT);
  

   this.router.post(`${this.getRouterName()}/register`, limit, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
       new RequestHandlerBuilder(res, req)
           .setAdapter(new UserDTO(req))
           .setMethod("registerUser")
           .setRegexValidation(regexValidationList(req))
           .setRequiredFiles(requiredBodyList(req), requiredNamesOf(requiredBodyList))
           .build();

         (this.getController() as AuthController).register(requestHandler);
   });

   this.router.post(`${this.getRouterName()}/login`, limit, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
           new RequestHandlerBuilder(res, req)
               .setAdapter(new UserDTO(req))
               .setMethod("loginUser")
               .setRegexValidation(regexValidationLoginList(req))
               .build();

       (this.getController() as AuthController).loginUser(requestHandler);
   });

   
   // The password policy for the sign-up form: public (API key, no JWT), never the list of forbidden passwords
   this.router.get(`${this.getRouterName()}/password-policy`, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler =
           new RequestHandlerBuilder(res, req)
               .setMethod("passwordPolicy")
               .build();

       (this.getController() as AuthController).passwordPolicy(requestHandler);
   });

   this.router.post(`${this.getRouterName()}/logout`, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
           new RequestHandlerBuilder(res, req)
               .setMethod("logoutUser")
               .build();

       (this.getController() as AuthController).logoutUser(requestHandler);
   });

   // Close every session of the account (every process of a cluster): needs the JWT
   this.router.post(`${this.getRouterName()}/logout_all`, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler =
           new RequestHandlerBuilder(res, req)
               .setMethod("logoutAllSessions")
               .build();

       (this.getController() as AuthController).logoutAllSessions(requestHandler);
   });



   /* RECOVER USER */
    // Send email to recover the user in case of inactive account
    this.router.post(`${this.getRouterName()}/recover_user`, limit, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
       new RequestHandlerBuilder(res, req)
           .setAdapter(new UserDTO(req))
           .setMethod("recoverUser")
           .setRegexValidation(regexValidationRecoverUserAndPassList(req))
           .setRequiredFiles(requiredBodyRecoverUserAndPassList(req), requiredNamesOf(requiredBodyRecoverUserAndPassList))
           .build();

       (this.getController() as AuthController).recoverUserByEmail(requestHandler);
   });


   // A new confirmation email for an account that is still pending: always the same answer
   this.router.post(`${this.getRouterName()}/resend_confirmation`, limit, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler =
       new RequestHandlerBuilder(res, req)
           .setMethod("resendConfirmation")
           .build();

       (this.getController() as AuthController).resendConfirmation(requestHandler);
   });

   this.router.get(`/active_user/:registerToken`, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
       new RequestHandlerBuilder(res, req)
           .setAdapter(new UserDTO(req))
           .setMethod("ActiveRegisterUser")
           .build();

       (this.getController() as AuthController).activeRegisterUser(requestHandler);
   });


   /*
       Refresh token: the refresh token travels in the body { "refresh_token": "..." }
   */
   this.router.post(`${this.getRouterName()}/refresh_token`, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler =
       new RequestHandlerBuilder(res, req)
           .setAdapter(new UserDTO(req))
           .setMethod("refreshToken")
           .build();

       (this.getController() as AuthController).refreshToken(requestHandler);
   });

   /*
       DEPRECATED: the refresh token in the URL ends up in proxy and access logs.
       Kept for apps that come from 1.x (AUTH.LEGACY_GET_REFRESH, off by default); answers with a "Deprecation: true" header. Use POST /auth/refresh_token.
   */
   this.router.get(`/refresh_token/:refreshToken`, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
       new RequestHandlerBuilder(res, req)
           .setAdapter(new UserDTO(req))
           .setMethod("refreshToken")
           .build();

       (this.getController() as AuthController).refreshToken(requestHandler);
   });

   this.router.get(`/confirmation_register/:registerToken`, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
       new RequestHandlerBuilder(res, req)
           .setAdapter(new UserDTO(req))
           .setMethod("confirmationRegister")
           .build();

       (this.getController() as AuthController).activeRegisterUser(requestHandler);
   });

   /*
       Forgot Password Logic
   */
   this.router.post(`/forgot_password`, limit, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
       new RequestHandlerBuilder(res, req)
           .setAdapter(new UserDTO(req))
           .setMethod("forgotPassword")
           .setRegexValidation(regexValidationRecoverUserAndPassList(req))
           .setRequiredFiles(requiredBodyRecoverUserAndPassList(req), requiredNamesOf(requiredBodyRecoverUserAndPassList))
           .build();

       (this.getController() as AuthController).forgotPassword(requestHandler);
   });

   // Verify the forgot password token and redirect to reset password URL front end
   this.router.get(`/verify_forgot_password/:forgotPassToken`, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
       new RequestHandlerBuilder(res, req)
           .setAdapter(new UserDTO(req))
           .setMethod("VerifyForgotPassword")
           .build();

       (this.getController() as AuthController).verifyForgotPassToken(requestHandler);
   });

   // Reset the password with the pass on the body
   this.router.post(`/reset_password/:forgotPassToken`, limit, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
       new RequestHandlerBuilder(res, req)
           .setAdapter(new UserDTO(req))
           .setMethod("resetPassword")
           .build();

       (this.getController() as AuthController).resetPassword(requestHandler);
   });

   // What the code of these routes reads from the body (the OpenAPI document, Postman and the client show it)
   const tokens = { type: "object", properties: { access_token: { type: "string" }, refresh_token: { type: "string" } } };
   this.describe("post", `${this.getRouterName()}/register`, {
       summary: "Create an account (the answer is the same whether the email already has one)",
       description: "The body is the user (first_name, last_name, email, password and the optional fields of the user) plus three optional parts. " +
           "consents: [{ type, version }] saved with the account in the same transaction; with PRIVACY.REQUIRED_CONSENTS set (GET /app/capabilities required_consents) the body must carry every required type at its current version, " +
           "otherwise 400 with data { reason: \"consents_required\", missing: [{ type, version }] } and nothing is created. " +
           "news_emails: the box \"I want to get news by email\" (GET /app/capabilities newsletter says whether to show it, never ticked): true gives the consent of the news at the version of the server, false leaves the account without news; without it the account was not asked (GET /me/context newsletter). " +
           "plan_intent: { plan_code, price_id?, quantity? } is the plan (and the seats, for a price per seat) the visitor chose on the price page; it is kept for the account (GET /me/context plan_intent) when the module billing is on. " +
           "An invalid plan_intent (an unknown, archived or private plan, a price of another plan or an archived price, seats of a price that has none) never breaks the registration: it is ignored, written to the log, and the visitor is told nothing.",
       body: {
           allOf: [
               { $ref: "#/components/schemas/UserInput" },
               {
                   type: "object",
                   properties: {
                       consents: { type: "array", maxItems: 20, items: { type: "object", required: ["type", "version"], properties: { type: { type: "string" }, version: { type: "string" } } } },
                       news_emails: { type: "boolean" },
                       plan_intent: { type: "object", required: ["plan_code"], properties: { plan_code: { type: "string" }, price_id: { type: ["integer", "null"] }, quantity: { type: ["integer", "null"], minimum: 1, maximum: 100000 } } },
                   },
               },
           ],
       },
       example: {
           first_name: "Example", last_name: "Owner", email: "owner@example.com", password: "{{password}}",
           consents: [{ type: "terms", version: "2026-01" }, { type: "privacy", version: "2026-01" }],
           news_emails: true,
           plan_intent: { plan_code: "pro", price_id: 12 },
       },
       response: { type: "object", required: ["email"], properties: { email: { type: "string", format: "email" } } },
       responseExample: { email: "owner@example.com" },
   });
   this.describe("post", `${this.getRouterName()}/login`, {
       summary: "Log in with an email and a password",
       description: "The answer has the access_token (send it as Bearer) and the refresh_token. With two-factor authentication on, it answers a challenge for POST /auth/2fa/verify. Errors: 401 \"Incorrect email, user name or password\" for a wrong password and for an account that does not exist (the same text). Only when the password is right it says why the account cannot enter: 403 with data { reason: \"account_not_confirmed\" } (use POST /auth/resend_confirmation), 403 with data { reason: \"account_suspended\" }, 401 with data { reason: \"account_locked\" } and a Retry-After header, and, with AUTH.SESSIONS.ON_LIMIT \"refuse_new\", 409 with data { reason: \"too_many_sessions\" }.",
       body: { type: "object", required: ["email", "password"], properties: { email: { type: "string", format: "email" }, password: { type: "string", maxLength: passwordMaxLength(config) } } },
       example: { email: "{{super_admin_email}}", password: "{{super_admin_password}}" },
       response: tokens,
       responseExample: { access_token: "<access-token>", refresh_token: "<refresh-token>", screens_access: ["USERS", "ORGANIZATIONS"] },
   });
   this.describe("post", `${this.getRouterName()}/resend_confirmation`, {
       summary: "Send a new confirmation email",
       description: "Public (API key, no JWT). It always answers the same 200 whether the account exists, is already confirmed or not: nobody learns which emails have an account. A new link is sent only to an account that is still pending, and it replaces the old ones. Limits (AUTH.RESEND_CONFIRMATION): over the limit per email nothing is sent (the same 200); over the limit per IP it answers 429 with data { reason: \"rate_limited\" } and Retry-After.",
       body: { type: "object", required: ["email"], properties: { email: { type: "string", format: "email" } } },
       example: { email: "owner@example.com" },
   });
   this.describe("post", `${this.getRouterName()}/refresh_token`, {
       summary: "Get new tokens with a refresh token",
       description: "The answer has a new access_token. With JWT.REFRESH_TOKEN.ROTATE on it also has a new refresh_token and the one you sent stops working: send the new one next time. Sending an old refresh token again closes the whole session (401). A session that ended because the platform suspended its company, or because the company closed, answers 401 with data { reason: \"organization_suspended\" } or { reason: \"organization_closed\" } so the person knows why; any other closed session answers 401 without a reason.",
       body: { type: "object", required: ["refresh_token"], properties: { refresh_token: { type: "string" } } },
       example: { refresh_token: "{{refresh_token}}" },
       response: tokens,
       responseExample: { access_token: "<access-token>", refresh_token: "<refresh-token>" },
   });
   this.describe("get", `/refresh_token/:refreshToken`, {
       summary: "Deprecated: get a new access token with the refresh token in the URL",
       description: "Use POST /auth/refresh_token: a token in the URL ends up in access logs. It answers the headers Deprecation and Link while AUTH.LEGACY_GET_REFRESH is on (off by default, for apps of 1.x) and 404 when it is off. Removed in 3.0.",
       response: tokens,
       deprecated: true,
   });
   this.describe("get", `/confirmation_register/:registerToken`, {
       summary: "Confirm the account with the token of the confirmation email",
       description: "Public. Answers JSON when the client sends Accept: application/json (a page of the front end that opens the link of the email); without it, the page of today while SERVER.IS_DEBUGGING and JSON otherwise. The link works once. With EMAIL.LINKS.MODE \"frontend\" (the default) the email leads to the front end, which calls this route.",
   });
   this.describe("get", `/verify_forgot_password/:forgotPassToken`, {
       summary: "Check the token of the forgot password email",
       description: "Public. Redirects to the reset password page of the front end; with Accept: application/json it answers { reset_url } instead of the redirect.",
   });
   this.describe("post", `/reset_password/:forgotPassToken`, {
       summary: "Set a new password with the token of the forgot password email",
       description: "The password follows the same policy as the register (AUTH.PASSWORD_POLICY, see GET /auth/password-policy). A password that fails it answers 400 with data { field: \"password\", rules: [codes of the rules it failed] }.",
       body: { type: "object", required: ["password"], properties: { password: regexFieldSchema(ConstRegex.PASSWORD_REQUIRED_REGEX) } },
       example: { password: "{{password}}" },
   });
   this.describe("get", `${this.getRouterName()}/password-policy`, {
       summary: "The rules a password must follow",
       description: "Public: it needs the API key but no JWT. The sign-up and reset forms use it to show the rules (and tick them as the user types). It never has the list of forbidden passwords: blocks_common_passwords only says whether there is one. A password that fails a rule answers 400 with data { field: \"password\", rules: [...] }, with the codes too_short, too_long, missing_lowercase, missing_uppercase, missing_digit, missing_symbol, contains_personal_info, common_password and custom_rule.",
       response: { type: "object", properties: {
           min_length: { type: "integer" }, max_length: { type: "integer" },
           require_lowercase: { type: "boolean" }, require_uppercase: { type: "boolean" }, require_digit: { type: "boolean" }, require_symbol: { type: "boolean" },
           blocks_personal_info: { type: "boolean" }, blocks_common_passwords: { type: "boolean" },
       } },
       responseExample: {
           min_length: 8, max_length: 128, require_lowercase: true, require_uppercase: true, require_digit: true, require_symbol: true,
           blocks_personal_info: true, blocks_common_passwords: false,
       },
   });
   this.describe("post", `${this.getRouterName()}/logout`, {
       summary: "Close the session of this token",
       body: { type: "object", properties: { refresh_token: { type: "string" } } },
       example: { refresh_token: "{{refresh_token}}" },
   });
   this.describe("post", `${this.getRouterName()}/logout_all`, {
       summary: "Close every session of the account in every process",
       body: { type: "object", properties: { refresh_token: { type: "string", description: "The refresh token of this session, so it is blocked too" } } },
       example: { refresh_token: "{{refresh_token}}" },
   });
}
}

export default AuthRoutes;
