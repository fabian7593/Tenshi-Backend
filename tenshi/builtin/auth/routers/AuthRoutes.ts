/*
    The routes of the auth module (register, login, logout, refresh token, password recovery...): each one
    builds its RequestHandlerBuilder and calls the controller.
*/
import { Request, Response, 
    RequestHandler, RequestHandlerBuilder, 
     GenericRoutes } from "@TenshiJS/modules/index";
import {  UserDTO, AuthController, 
     regexValidationList, requiredBodyList, 
     regexValidationRecoverUserAndPassList, requiredBodyRecoverUserAndPassList
   } from "@TenshiJS/builtin/auth/index";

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
  

   this.router.post(`${this.getRouterName()}/register`, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
       new RequestHandlerBuilder(res, req)
           .setAdapter(new UserDTO(req))
           .setMethod("registerUser")
           .setRegexValidation(regexValidationList(req))
           .setRequiredFiles(requiredBodyList(req))
           .build();

         (this.getController() as AuthController).register(requestHandler);
   });

   this.router.post(`${this.getRouterName()}/login`, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
           new RequestHandlerBuilder(res, req)
               .setAdapter(new UserDTO(req))
               .setMethod("loginUser")
               .setRegexValidation(regexValidationList(req))
               .build();

       (this.getController() as AuthController).loginUser(requestHandler);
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
    this.router.post(`${this.getRouterName()}/recover_user`, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
       new RequestHandlerBuilder(res, req)
           .setAdapter(new UserDTO(req))
           .setMethod("recoverUser")
           .setRegexValidation(regexValidationRecoverUserAndPassList(req))
           .setRequiredFiles(requiredBodyRecoverUserAndPassList(req))
           .build();

       (this.getController() as AuthController).recoverUserByEmail(requestHandler);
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
       Kept for older clients; answers with a "Deprecation: true" header. Use POST /auth/refresh_token.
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
   this.router.post(`/forgot_password`, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
       new RequestHandlerBuilder(res, req)
           .setAdapter(new UserDTO(req))
           .setMethod("forgotPassword")
           .setRegexValidation(regexValidationRecoverUserAndPassList(req))
           .setRequiredFiles(requiredBodyRecoverUserAndPassList(req))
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
   this.router.post(`/reset_password/:forgotPassToken`, async (req: Request, res: Response) => {
       const requestHandler: RequestHandler = 
       new RequestHandlerBuilder(res, req)
           .setAdapter(new UserDTO(req))
           .setMethod("resetPassword")
           .build();

       (this.getController() as AuthController).resetPassword(requestHandler);
   });

   // What the code of these routes reads from the body (the OpenAPI document, Postman and the client show it)
   const tokens = { type: "object", properties: { access_token: { type: "string" }, refresh_token: { type: "string" } } };
   this.describe("post", `${this.getRouterName()}/login`, {
       summary: "Log in with an email and a password",
       description: "The answer has the access_token (send it as Bearer) and the refresh_token. With two-factor authentication on, it answers a challenge for POST /auth/2fa/verify.",
       body: { type: "object", required: ["email", "password"], properties: { email: { type: "string", format: "email" }, password: { type: "string" } } },
       example: { email: "{{super_admin_email}}", password: "{{super_admin_password}}" },
       response: tokens,
   });
   this.describe("post", `${this.getRouterName()}/refresh_token`, {
       summary: "Get new tokens with a refresh token",
       body: { type: "object", required: ["refresh_token"], properties: { refresh_token: { type: "string" } } },
       example: { refresh_token: "{{refresh_token}}" },
       response: tokens,
   });
   this.describe("post", `/reset_password/:forgotPassToken`, {
       summary: "Set a new password with the token of the forgot password email",
       body: { type: "object", required: ["password"], properties: { password: { type: "string" } } },
       example: { password: "{{password}}" },
   });
   this.describe("post", `${this.getRouterName()}/logout`, {
       summary: "Close the session of this token",
       body: { type: "object", properties: { refresh_token: { type: "string" } } },
       example: { refresh_token: "{{refresh_token}}" },
   });
}
}

export default AuthRoutes;
