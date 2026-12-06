import { RuleError } from "@TenshiJS/errors/RuleError";

/*
    Why a social login did not work. The code (never the message) is what the front end receives in
    ?error=<code> after the callback: it is safe to show and stable to translate. The message, with
    the details, goes only to the server log. It is a RuleError, so the routes answer it with a table
    (see OAUTH_PROVIDER_RULES in the auth module).
*/

export type OAuthErrorCode =
    | "disabled"            // MODULES.oauth or OAUTH.PROVIDERS.<NAME>.ENABLED is false (answered 404)
    | "not_configured"      // the provider is on but has no CLIENT_ID / CLIENT_SECRET / REDIRECT_URI (503)
    | "unknown_provider"    // a provider Tenshi has no adapter for
    | "access_denied"       // the user cancelled at the provider
    | "invalid_state"       // the state is unknown, expired, used, or of another provider (CSRF, old tab)
    | "provider_error"      // the provider answered an error or could not be reached
    | "invalid_id_token"    // the id_token failed a check (signature, issuer, audience, expiry, nonce)
    | "email_missing"       // the provider gave no email (GitHub with every email private and unverified)
    | "email_not_verified"  // the provider says the email is not verified: it cannot link nor create accounts
    | "account_disabled"    // the account exists but is suspended, closed or deleted
    | "identity_in_use"     // that account of the provider is already linked to another user (409)
    | "signup_disabled"     // OAUTH.ALLOW_SIGNUP is false and the email has no account
    | "role_not_allowed"    // OAUTH.DEFAULT_ROLE is not a public role
    | "provider_already_linked" // the account already has an account of that provider (one per provider)
    | "invalid_client_state";   // the client_state given to start is missing or is not 16 to 128 URL-safe characters

export class OAuthError extends RuleError<OAuthErrorCode> {}
