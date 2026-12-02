import type { SubscriptionState } from "@TenshiJS/builtin/email/services/EmailDeliveryService";

/*
    The tiny page of the link of unsubscribe (GET /email/unsubscribe/:token and what a browser gets after pressing its button). No
    script, no external file, no data of the user: only the words and one form. It speaks the language of the user (en or es).
*/

const TEXTS = {
    en: {
        title: "Your news emails",
        ok: "You receive our news by email.", okButton: "Unsubscribe from news",
        unsubscribed: "You will not receive our news by email any more. You still receive the emails of your account (confirmations, security notices).", unsubscribedButton: "Subscribe again",
        blocked: "Your address does not receive news (it bounced or marked an email as spam). Contact us if this is a mistake.",
        invalid: "This link is not valid.",
    },
    es: {
        title: "Tus correos de novedades",
        ok: "Recibes nuestras novedades por correo.", okButton: "Dejar de recibir novedades",
        unsubscribed: "Ya no recibirás nuestras novedades por correo. Sigues recibiendo los correos de tu cuenta (confirmaciones, avisos de seguridad).", unsubscribedButton: "Volver a suscribirme",
        blocked: "Tu dirección no recibe novedades (rebotó o marcó un correo como spam). Escríbenos si es un error.",
        invalid: "Este enlace no es válido.",
    },
};

const STYLE = "body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#222}button{font-size:1rem;padding:.6rem 1.2rem;cursor:pointer}";

/** The page for [state] (null = the link is not valid). [token] is the signed token the forms post to. */
export function unsubscribePage(state: SubscriptionState | null, token: string): string {
    const text = state?.language?.toLowerCase().startsWith("es") ? TEXTS.es : TEXTS.en;
    let body: string;
    if (state === null) {
        body = `<p>${text.invalid}</p>`;
    } else if (state.email_status === "ok") {
        body = `<p>${text.ok}</p><form method="post" action="/email/unsubscribe/${encodeURIComponent(token)}"><button type="submit">${text.okButton}</button></form>`;
    } else if (state.email_status === "unsubscribed") {
        body = `<p>${text.unsubscribed}</p><form method="post" action="/email/resubscribe/${encodeURIComponent(token)}"><button type="submit">${text.unsubscribedButton}</button></form>`;
    } else {
        body = `<p>${text.blocked}</p>`;
    }
    return `<!doctype html><html lang="${text === TEXTS.es ? "es" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${text.title}</title><style>${STYLE}</style></head><body><h1>${text.title}</h1>${body}</body></html>`;
}