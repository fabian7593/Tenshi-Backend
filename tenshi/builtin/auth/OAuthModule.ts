import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { OAuthIdentity } from "@TenshiJS/entity/OAuthIdentity";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import OAuthRoutes from "@TenshiJS/builtin/auth/routers/OAuthRoutes";

/**
 * Module oauth: the social login with Google, GitHub and LinkedIn (OAuth 2.0 / OpenID Connect).
 * Each provider is turned on in OAUTH.PROVIDERS.<NAME>.ENABLED.
 */
export const oauthModule = defineModule({
    name: "oauth",
    version: "2.0.0",
    description: "Social login with Google, GitHub and LinkedIn",
    routes: () => [new OAuthRoutes()],
    disabledMessage: ConstMessagesJson.OAUTH_DISABLED,
    entities: [OAuthIdentity],
    migrations: [coreModuleMigrationsDir("oauth")],
    auditedActions: ["oauth.linked", "oauth.unlinked"],
});
