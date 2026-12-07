import ConfigManager from "tenshi/config/ConfigManager";
import { unsubscribeToken, unsubscribeUrl } from "tenshi/services/EmailServices/Unsubscribe";

/*
    Where the buttons of the emails lead.

    EMAIL.LINKS.MODE "frontend" (default): COMPANY.FRONT_END_HOST + the path of EMAIL.LINKS ({token} is replaced).
    EMAIL.LINKS.MODE "backend": the links of Tenshi 2.0 (the routes of this server), for a project without front end.
*/

export type EmailLinkKind = "confirm_account" | "reset_password" | "confirm_email" | "unsubscribe" | "login" | "recover_user" | "accept_invitation" | "forgot_password" | "billing";

function join(base: string, path: string): string {
    const cleanBase = String(base ?? "").replace(/\/+$/, "");
    return cleanBase + (path.startsWith("/") || path === "" ? "" : "/") + path;
}

/** The link of [kind] for [token] (the token is encoded). Never throws. */
export function emailLink(kind: EmailLinkKind, token: string = ""): string {
    const config = ConfigManager.getInstance().getConfig();
    const links = config.EMAIL.LINKS;
    const encoded = encodeURIComponent(token);
    if (kind === "login") return links.LOGIN || config.COMPANY.LOGIN_URL;
    // "Recover your password": the page of the front end that asks for the email (without a front end, the login page)
    if (kind === "forgot_password") return links.MODE === "backend" ? (links.LOGIN || config.COMPANY.LOGIN_URL) : join(config.COMPANY.FRONT_END_HOST, links.FORGOT_PASSWORD);
    // The page where the next period is paid lives in the front end in both modes (a project without one sets EMAIL.LINKS.BILLING to a full address)
    if (kind === "billing") return /^https?:\/\//i.test(links.BILLING) ? links.BILLING : join(config.COMPANY.FRONT_END_HOST, links.BILLING);
    if (links.MODE === "backend") {
        const backend = (path: string) => join(config.COMPANY.BACKEND_HOST, path) + encoded;
        switch (kind) {
            case "confirm_account": return backend("confirmation_register/");
            case "recover_user": return backend("active_user/");
            case "confirm_email": return backend("me/email/confirm/");
            case "unsubscribe": return token === "" ? "" : unsubscribeUrl(token);
            case "reset_password": return join(config.COMPANY.FRONT_END_HOST, config.COMPANY.RESET_PASSWORD_URL) + encoded;
            case "accept_invitation": return join(config.COMPANY.FRONT_END_HOST, links.ACCEPT_INVITATION).replace("{token}", encoded);
        }
    }
    const front = (path: string) => join(config.COMPANY.FRONT_END_HOST, path).replace("{token}", encoded);
    switch (kind) {
        case "confirm_account": case "recover_user": return front(links.CONFIRM_ACCOUNT);
        case "reset_password": return front(links.RESET_PASSWORD);
        case "confirm_email": return front(links.CONFIRM_EMAIL);
        case "accept_invitation": return front(links.ACCEPT_INVITATION);
        default: return "";
        // For the unsubscribe the argument is the id of the user: the token is signed here
        case "unsubscribe": return token === "" ? "" : join(config.COMPANY.FRONT_END_HOST, links.UNSUBSCRIBE).replace("{token}", unsubscribeToken(token));
    }
}
