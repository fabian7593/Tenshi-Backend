import { OidcProvider } from "tenshi/oauth/providers/OidcProvider";

/*
    LinkedIn ("Sign In with LinkedIn using OpenID Connect"). Add that product to the app in the LinkedIn
    developer portal, register <backend>/auth/oauth/linkedin/callback as redirect URL, and set
    OAUTH.PROVIDERS.LINKEDIN.CLIENT_ID / CLIENT_SECRET (TENSHI_OAUTH_LINKEDIN_CLIENT_SECRET).

    Its id_token carries sub, email, email_verified, given_name and family_name, like Google. When a
    LinkedIn app does not accept PKCE, set OAUTH.PROVIDERS.LINKEDIN.PKCE to false (state and nonce
    still protect the login).
*/
export class LinkedInProvider extends OidcProvider {}
