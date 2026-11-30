import { defineModule } from "@TenshiJS/modules/defineModule";
import EmailRoutes from "@TenshiJS/builtin/email/routers/EmailRoutes";

/** Sample module email: an administrator sends an email to the users (the email service itself is part of the core). */
export const emailModule = defineModule({
    name: "email",
    version: "2.0.0",
    description: "Send emails to the users from the API",
    enabledByDefault: true,
    routes: () => [new EmailRoutes()],
    permissions: [{ module: "SEND_MAIL", actions: ["CREATE"], description: "Send emails" }],
});
