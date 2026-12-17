import ConfigManager from "tenshi/config/ConfigManager";
import { unsubscribeToken, unsubscribeUrl } from "tenshi/services/EmailServices/Unsubscribe";

/*
    Where the buttons of the emails lead.

    EMAIL.LINKS.MODE "frontend" (default): COMPANY.FRONT_END_HOST + the path of EMAIL.LINKS ({token} is replaced).
    EMAIL.LINKS.MODE "backend": the links of Tenshi 2.0 (the routes of this server), for a project without front end.

    The links of the account (confirm it, the password, the email, the unsubscribe) always use the main domain. The invitation is the link
    of a company, so companyLink() takes it to the custom domain of the company when it has one (2.1q, ADR 0032).
*/

export type EmailLinkKind = "confirm_account" | "reset_password" | "confirm_email" | "unsubscribe" | "login" | "recover_user" | "accept_invitation" | "forgot_password"
    | "billing" | "plans" | "companies" | "brand" | "review_payment" | "credits";

/** The pages of the front end the notices open: they live there in both modes, and need no token. */
const NOTICE_PAGES = Object.freeze({ billing: "BILLING", plans: "PLANS", companies: "COMPANIES", brand: "BRAND", review_payment: "REVIEW_PAYMENT", credits: "CREDITS" } as const);

function join(base: string, path: string): string {
    const cleanBase = String(base ?? "").replace(/\/+$/, "");
    return cleanBase + (path.startsWith("/") || path === "" ? "" : "/") + path;
}

/**
 * What a notification in the app opens for [url]: only the path ("/billing/plans") when the page is of the front end of the project, so the
 * person stays on the address they are in (the main domain or the custom domain of a company); the full address otherwise.
 */
export function inAppUrl(url: string): string {
    const front = String(ConfigManager.getInstance().getConfig().COMPANY.FRONT_END_HOST ?? "").replace(/\/+$/, "");
    if (front === "" || (url !== front && !url.startsWith(front + "/"))) return url;
    return url.slice(front.length) || "/";
}

/**
 * [link], a link of a company, on [domain] (its custom domain): "https://app.acme.com" in place of COMPANY.FRONT_END_HOST, the path as it
 * was. With no domain, or when the link is not of the front end, it stays as it is.
 */
export function companyLink(link: string, domain: string | null): string {
    if (!domain) return link;
    const path = inAppUrl(link);
    return path === link && !link.startsWith("/") ? link : join(`https://${domain}`, path);
}

/** The page [path] of the front end ("/schedules"). */
export function frontPage(path: string): string {
    return join(ConfigManager.getInstance().getConfig().COMPANY.FRONT_END_HOST, path);
}

/**
 * 3.1.26: the page [path] of the company [organizationId], for who may be working in another one when they press the button: the page
 * /open of the front end changes the company first. Without companies, the page itself. The slashes stay as they are: a sign-in page
 * that keeps where the person was going refuses an address with hidden ones.
 */
export function companyPage(path: string, organizationId: string | null): string {
    if (organizationId === null) return frontPage(path);
    return frontPage(`/open?company=${encodeURIComponent(organizationId)}&to=${encodeURIComponent(path).replace(/%2F/g, "/")}`);
}

/**
 * 3.1.27: the page [kind] of the company [organizationId] for the button of a notice: who has several companies opens the one the notice
 * talks about, not the one they were working in. Without companies, or with a page outside the front end, the page itself.
 */
export function companyNoticeLink(kind: "billing" | "plans" | "brand" | "credits", organizationId: string | null | undefined): string {
    const url = emailLink(kind);
    const path = inAppUrl(url);
    return organizationId && path.startsWith("/") ? companyPage(path, organizationId) : url;
}

/** The link of [kind] for [token] (the token is encoded). Never throws. */
export function emailLink(kind: EmailLinkKind, token: string = ""): string {
    const config = ConfigManager.getInstance().getConfig();
    const links = config.EMAIL.LINKS;
    const encoded = encodeURIComponent(token);
    if (kind === "login") return links.LOGIN || config.COMPANY.LOGIN_URL;
    // "Recover your password": the page of the front end that asks for the email (without a front end, the login page)
    if (kind === "forgot_password") return links.MODE === "backend" ? (links.LOGIN || config.COMPANY.LOGIN_URL) : join(config.COMPANY.FRONT_END_HOST, links.FORGOT_PASSWORD);
    // The pages of the notices live in the front end in both modes (a project without one sets EMAIL.LINKS.BILLING and the others to a full address)
    if (kind === "billing" || kind === "plans" || kind === "companies" || kind === "brand" || kind === "review_payment" || kind === "credits") {
        const page = links[NOTICE_PAGES[kind]].replace("{id}", encoded);
        return /^https?:\/\//i.test(page) ? page : join(config.COMPANY.FRONT_END_HOST, page);
    }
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
