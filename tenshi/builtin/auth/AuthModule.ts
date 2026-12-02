import { defineModule } from "@TenshiJS/modules/defineModule";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { AuthTicket } from "@TenshiJS/entity/AuthTicket";
import { TwoFactorRecoveryCode } from "@TenshiJS/entity/TwoFactorRecoveryCode";
import { UserSession } from "@TenshiJS/entity/UserSession";
import { AuthTicketRepository } from "@TenshiJS/security/AuthTicketRepository";
import { purgeExpiredRevocations } from "@TenshiJS/utils/nodeCacheUtils";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import AuthRoutes from "@TenshiJS/builtin/auth/routers/AuthRoutes";
import TwoFactorRoutes from "@TenshiJS/builtin/auth/routers/TwoFactorRoutes";
import SessionRoutes from "@TenshiJS/builtin/auth/routers/SessionRoutes";
import CapabilitiesRoutes from "@TenshiJS/builtin/auth/routers/CapabilitiesRoutes";
import { authPrivacyHandler } from "@TenshiJS/builtin/auth/privacy/AuthPrivacy";
import { sessionPrivacyHandler } from "@TenshiJS/builtin/auth/privacy/SessionPrivacy";
import { purgeOldSessions } from "@TenshiJS/builtin/auth/services/UserSessionService";

/**
 * Core module auth: register, login, tokens, sessions (table user_sessions: each login, its device
 * and how it ended), password recovery and two-factor authentication (the social login is the
 * module oauth). Always on.
 */
export const authModule = defineModule({
    name: "auth",
    version: "2.0.0",
    description: "Register, login, tokens, sessions, password recovery and 2FA",
    core: true,
    // A user with 2FA on needs /auth/2fa/verify: both routers are always mounted
    routes: () => [new AuthRoutes(), new TwoFactorRoutes(), new SessionRoutes(), new CapabilitiesRoutes()],
    entities: [AuthTicket, TwoFactorRecoveryCode, UserSession],
    // User_sessions.organization_id (the organization of the tokens of a session, multi-tenant)
    migrations: [coreModuleMigrationsDir("auth")],
    jobs: [
        {
            // The revoked tokens that already expired (one process of the cluster runs it)
            name: "tenshi:purge-revoked-tokens",
            cron: "17 * * * *",
            handler: async () => {
                if (ConfigManager.getInstance().getConfig().JWT.REVOCATION_STORE !== "memory") {
                    await purgeExpiredRevocations(true);
                }
            },
        },
        {
            // OAuth states, exchange codes and 2FA challenges that expired (single-use values of the logins)
            name: "tenshi:purge-auth-tickets",
            cron: "*/30 * * * *",
            handler: () => new AuthTicketRepository().purgeExpired(),
        },
        {
            // The sessions over for more than SESSIONS.RETENTION_DAYS (0 keeps them)
            name: "tenshi:purge-user-sessions",
            cron: "45 3 * * *",
            handler: () => purgeOldSessions(),
        },
    ],
    privacy: [authPrivacyHandler, sessionPrivacyHandler],
    permissions: [
        { key: "session.read", description: "See the sessions of the users" },
        { key: "session.revoke", description: "Close the sessions of the users below the own level" },
        { key: "session.report", description: "The report of the logins by user and day" },
        { key: "ui.sessions", description: "The screen of the sessions and the login report" },
    ],
    auditedActions: [
        "user.registered", "user.logged_in", "user.login_failed", "user.logged_out", "session.revoked",
        "user.password_changed", "user.two_factor_enabled", "user.two_factor_disabled",
    ],
});
