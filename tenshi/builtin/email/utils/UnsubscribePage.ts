import type { SubscriptionState } from "@TenshiJS/builtin/email/services/EmailDeliveryService";
import { Language } from "@TenshiJS/i18n/Languages";
import { defaultLanguage, pickLanguage } from "@TenshiJS/i18n/PersonLanguage";
import { textsFor } from "@TenshiJS/i18n/Texts";

/*
    The tiny page of the link of unsubscribe (GET /email/unsubscribe/:token and what a browser gets after pressing its button). No
    script, no external file, no data of the user: only the words and one form. It speaks the language of the user
    (tenshi/data/json/i18n/unsubscribe.<language>.json); a link that is not valid has no user, so it speaks the one of the browser.
*/

const say = textsFor("unsubscribe");

const STYLE = "body{font-family:system-ui,-apple-system,\"Segoe UI\",Roboto,\"PingFang SC\",\"Hiragino Sans\",\"Microsoft YaHei\",\"Yu Gothic\",\"Noto Sans CJK SC\",\"Noto Sans CJK JP\",sans-serif;" +
    "max-width:32rem;margin:4rem auto;padding:0 1rem;color:#222}button{font-size:1rem;padding:.6rem 1.2rem;cursor:pointer}";

/** The page for [state] (null = the link is not valid, then in the language [asked]). [token] is the signed token the forms post to. */
export function unsubscribePage(state: SubscriptionState | null, token: string, asked: Language = defaultLanguage()): string {
    const language = state === null ? asked : pickLanguage(state.language);
    const text = (key: string) => say(language, key);
    let body: string;
    if (state === null) {
        body = `<p>${text("invalid")}</p>`;
    } else if (state.subscribed) {
        body = `<p>${text("subscribed")}</p><form method="post" action="/email/unsubscribe/${encodeURIComponent(token)}"><button type="submit">${text("unsubscribeButton")}</button></form>`;
    } else if (state.email_status === "ok" || state.email_status === "unsubscribed") {
        body = `<p>${text("unsubscribed")}</p><form method="post" action="/email/resubscribe/${encodeURIComponent(token)}"><button type="submit">${text("subscribeButton")}</button></form>`;
    } else {
        body = `<p>${text("blocked")}</p>`;
    }
    const title = text("title");
    return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${STYLE}</style></head><body><h1>${title}</h1>${body}</body></html>`;
}
