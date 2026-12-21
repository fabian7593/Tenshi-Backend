import { createHmac, timingSafeEqual } from "crypto";
import { PaymentStatus } from "tenshi/payments/PaymentTypes";
import type { Language } from "tenshi/i18n/Languages";
import { formatMoney, formatNumber } from "tenshi/i18n/Formats";
import { textsFor } from "tenshi/i18n/Texts";

/*
    The checkout of the fake payment provider (test mode). A real provider has a hosted page where the customer pays (Stripe test
    mode, the PayPal sandbox); the fake one has this one, served by the same backend, so the redirect, embedded and 3-D Secure flows
    can be tried end to end without accounts or keys. The production guard refuses the fake provider, so these pages never exist there.

    This file holds what has no HTTP in it: the address, the token of the buttons, the event a button sends, and the HTML.
    The routes are in builtin/payments (FakeCheckoutController).

        GET  /payments/fake/checkout?payment=<id>&reference=<ref>   the page of the redirect flow
        GET  /payments/fake/checkout/embedded?payment=<id>          the same, for an iframe
        GET  /payments/fake/checkout/3ds?payment=<id>               the screen of the bank (3-D Secure)
        POST /payments/fake/checkout/<id>/<result>                  a button: the signed webhook goes through the normal webhook path

    The pages speak the language of the person who pays (tenshi/data/json/i18n/checkout.<language>.json), and say first that they are a test.
*/

/** The method the checkout saves: the one the direct flow saves with the token fake_tok_success (FAKE_TOKENS.SUCCESS; not imported to avoid a cycle). */
const SAVED_METHOD_REF = "fake_tok_success";

/** The default address of the pages when PAYMENTS.PROVIDERS.FAKE.CHECKOUT_URL is empty. */
export const FAKE_CHECKOUT_PATH = "/payments/fake/checkout";

/** The three screens (the "view" of a page and of its buttons). */
export type CheckoutView = "checkout" | "embedded" | "3ds";

/** What a button says happened. */
export type CheckoutResult = "pay_save" | "pay_once" | "decline" | "cancel" | "approve" | "fail";

/** The buttons of each screen, in the order they are shown. */
export const CHECKOUT_RESULTS: Readonly<Record<CheckoutView, ReadonlyArray<CheckoutResult>>> = Object.freeze({
    checkout: ["pay_save", "pay_once", "decline", "cancel"],
    embedded: ["pay_save", "pay_once", "decline", "cancel"],
    "3ds": ["approve", "fail"],
});

const say = textsFor("checkout");

/** The status a payment must have for its page to offer a button: waiting for the customer (3-D Secure: waiting for the bank). */
export function payableStatus(view: CheckoutView): PaymentStatus {
    return view === "3ds" ? "requires_action" : "pending";
}

/**
 * The base address of the pages: CHECKOUT_URL when it is set (without the trailing slashes), otherwise the routes of this backend
 * (COMPANY.BACKEND_HOST + /payments/fake/checkout).
 */
export function fakeCheckoutUrl(settings: Record<string, any>, backendHost: unknown): string {
    const configured = String(settings.CHECKOUT_URL ?? "").trim();
    if (configured !== "") return configured.replace(/\/+$/, "");
    return `${String(backendHost ?? "").trim().replace(/\/+$/, "")}${FAKE_CHECKOUT_PATH}`;
}

/** The token a page carries and its buttons send back (CSRF): an HMAC of the payment, keyed with the webhook secret of the provider. */
export function checkoutToken(secret: string, providerPaymentId: string): string {
    return createHmac("sha256", secret).update(`fake-checkout:${providerPaymentId}`).digest("hex");
}

/** Whether [token] is the token of that payment (compared in constant time). */
export function checkoutTokenMatches(secret: string, providerPaymentId: string, token: unknown): boolean {
    if (typeof token !== "string" || token === "") return false;
    const expected = Buffer.from(checkoutToken(secret, providerPaymentId));
    const given = Buffer.from(token);
    return given.length === expected.length && timingSafeEqual(given, expected);
}

/** What the webhook needs to know about the payment. */
export interface CheckoutPayment {
    providerPaymentId: string;
    reference: string;
    amount: number;
    currency: string;
}

/** The status that a result tells the page that opened it (the message of the embedded page). */
export function outcomeOf(result: CheckoutResult): "succeeded" | "failed" | "canceled" {
    if (result === "pay_save" || result === "pay_once" || result === "approve") return "succeeded";
    return result === "cancel" ? "canceled" : "failed";
}

/**
 * The webhook a button sends, as the fake provider would: null for "cancel" (the customer left; a real checkout tells nothing and the
 * payment stays pending until it expires). The id of the event is one per payment, so a second click is a duplicate and nothing happens twice.
 */
export function checkoutEvent(result: CheckoutResult, payment: CheckoutPayment): { id: string; type: string; data: Record<string, unknown> } | null {
    if (result === "cancel") return null;
    const data: Record<string, unknown> = {
        payment_id: payment.providerPaymentId, reference: payment.reference, amount: payment.amount, currency: payment.currency,
    };
    const id = `fake-checkout:${payment.providerPaymentId}`;
    if (result === "pay_once") return { id, type: "payment.succeeded", data };
    if (result === "pay_save" || result === "approve") {
        // The same saved method as the direct flow with fake_tok_success: the renewals charge it
        return { id, type: "payment.succeeded", data: { ...data, payment_method_ref: SAVED_METHOD_REF, card_brand: "visa", card_last4: "4242" } };
    }
    return { id, type: "payment.failed", data: { ...data, reason: result === "decline" ? "card_declined" : "authentication_failed" } };
}

/** Text that goes into HTML. */
export function escapeHtml(text: unknown): string {
    return String(text ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] as string));
}

const STYLE = "body{font-family:system-ui,sans-serif;background:#f4f5f7;color:#1b1f24;margin:0}" +
    "main{max-width:26rem;margin:2rem auto;padding:1.5rem;background:#fff;border:1px solid #c9ced6;border-radius:.5rem}" +
    "h1{font-size:1.25rem;margin:.25rem 0 1rem}" +
    ".notice{background:#fff3cd;color:#4d3b00;border:1px solid #b38600;border-radius:.25rem;padding:.5rem .75rem;margin:0 0 1rem;font-weight:600}" +
    "dl{display:grid;grid-template-columns:auto 1fr;gap:.35rem 1rem;margin:0 0 1.25rem}dt{color:#4a5260}dd{margin:0;font-weight:600;overflow-wrap:anywhere}" +
    ".actions{display:grid;gap:.6rem}button{font:inherit;padding:.65rem 1rem;border-radius:.35rem;border:1px solid #1b4fa8;background:#1b4fa8;color:#fff;cursor:pointer}" +
    "button.secondary{background:#fff;color:#1b4fa8}button:focus-visible{outline:3px solid #f59e0b;outline-offset:2px}";

/** What a page shows about the payment (no personal data: what is paid, amount, reference), in the language of who pays. */
export interface CheckoutPageData extends CheckoutPayment {
    language: Language;
    /** The name of the plan, when the payment is for one */
    planName: string | null;
    /** The credits of the pack, when the payment is for one */
    credits: number | null;
}

/** The messages a page without a payment (or with one that cannot go on) shows: "<name>.title" and "<name>.body" of the texts. */
export type CheckoutMessage = "notFound" | "off" | "expired" | "invalid" | "refused";

function shell(language: Language, title: string, body: string, nonce: string | null = null, script: string | null = null): string {
    const tag = script !== null ? `<script${nonce ? ` nonce="${escapeHtml(nonce)}"` : ""}>${script}</script>` : "";
    return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
        `<title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>` +
        `<p class="notice" role="note">${escapeHtml(say(language, "notice"))}</p>${body}</main>${tag}</body></html>`;
}

/** What is paid: the plan or the pack of credits. null when the payment is for neither (it shows only its amount). */
function itemOf(data: CheckoutPageData): string | null {
    if (data.planName) return say(data.language, "plan", { plan: data.planName });
    return data.credits !== null ? say(data.language, "pack", { credits: formatNumber(data.credits, data.language) }) : null;
}

function summary(data: CheckoutPageData): string {
    const rows: Array<[string, string | null]> = [
        ["item", itemOf(data)], ["total", formatMoney(data.amount, data.currency, data.language)], ["reference", data.reference],
    ];
    return `<dl>${rows.filter(([, value]) => value !== null)
        .map(([label, value]) => `<dt>${escapeHtml(say(data.language, label))}</dt><dd>${escapeHtml(value)}</dd>`).join("")}</dl>`;
}

/** The page with its buttons (the form posts to the route of each result with the token of the payment). */
export function checkoutPage(view: CheckoutView, data: CheckoutPageData, token: string): string {
    const heading = say(data.language, view === "3ds" ? "bankTitle" : "title");
    const id = encodeURIComponent(data.providerPaymentId);
    const buttons = CHECKOUT_RESULTS[view].map((result, index) =>
        `<button type="submit" formaction="${FAKE_CHECKOUT_PATH}/${id}/${result}"${index > 0 ? ' class="secondary"' : ""}>${escapeHtml(say(data.language, `button.${result}`))}</button>`).join("");
    return shell(data.language, heading, `<h1>${escapeHtml(heading)}</h1>${summary(data)}<p>${escapeHtml(say(data.language, view === "3ds" ? "bankBody" : "choose"))}</p>` +
        `<form method="post" action="${FAKE_CHECKOUT_PATH}/${id}/${CHECKOUT_RESULTS[view][0]}"><input type="hidden" name="token" value="${escapeHtml(token)}">` +
        `<input type="hidden" name="view" value="${view}"><div class="actions">${buttons}</div></form>`);
}

/** The page of a payment that is no longer waiting: there is nothing to pay twice. */
export function closedPage(data: CheckoutPageData, status: string): string {
    const title = say(data.language, "closed.title");
    return shell(data.language, title, `<h1>${escapeHtml(title)}</h1>${summary(data)}` +
        `<p>${escapeHtml(say(data.language, "closed.body", { status: say(data.language, `status.${status}`) }))}</p>`);
}

/** The page when the payment cannot be shown or cannot go on (one that does not exist is a 404 and has no data). */
export function messagePage(language: Language, message: CheckoutMessage): string {
    const title = say(language, `${message}.title`);
    return shell(language, title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(say(language, `${message}.body`))}</p>`);
}

/** The page after a button of the redirect flow: where there is no address to go back to, or while the browser goes there ([redirecting]). */
export function donePage(language: Language, result: CheckoutResult, redirecting: boolean): string {
    const title = say(language, result === "cancel" ? "sent.canceled" : "sent.title");
    return shell(language, title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(say(language, redirecting ? "redirecting" : "back"))}</p>`);
}

/**
 * "Payment sent": what the embedded page shows after a button. It tells the page that opened the iframe by postMessage,
 * only to [parentOrigin] (never "*"); without a valid origin it tells nobody.
 */
export function sentPage(data: CheckoutPageData, result: CheckoutResult, parentOrigin: string | null, nonce: string): string {
    const status = outcomeOf(result);
    const message = JSON.stringify({ type: "tenshi:fake-payment", payment: data.providerPaymentId, status }).replace(/</g, "\\u003c");
    const script = parentOrigin === null ? null : `window.parent.postMessage(${message}, ${JSON.stringify(parentOrigin)});`;
    const title = say(data.language, result === "cancel" ? "sent.canceled" : "sent.title");
    return shell(data.language, title, `<h1>${escapeHtml(title)}</h1>${summary(data)}`, nonce, script);
}
