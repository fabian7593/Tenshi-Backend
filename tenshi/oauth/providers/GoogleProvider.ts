import { OidcProvider } from "tenshi/oauth/providers/OidcProvider";
import { OAuthAuthorizationRequest } from "tenshi/oauth/providers/IOAuthProvider";

/*
    Google (OpenID Connect). Register the app in the Google Cloud console ("OAuth client ID", type
    "Web application") with the redirect URI <backend>/auth/oauth/google/callback, and set
    OAUTH.PROVIDERS.GOOGLE.CLIENT_ID / CLIENT_SECRET (TENSHI_OAUTH_GOOGLE_CLIENT_SECRET).

    The id_token has sub, email, email_verified, given_name and family_name: the standard reading of
    OidcProvider is enough. Google shows the account chooser, so a user with several accounts picks one.
*/
export class GoogleProvider extends OidcProvider {
    authorizationUrl(request: OAuthAuthorizationRequest): string {
        const url = new URL(super.authorizationUrl(request));
        url.searchParams.set("prompt", "select_account");
        return url.toString();
    }
}
