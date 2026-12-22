import { randomBytes } from "crypto";
import { Request, Response } from "@TenshiJS/modules/index";
import { config } from "@TenshiJS/index";
import { Payment } from "@TenshiJS/entity/Payment";
import { withoutTenant } from "@TenshiJS/tenancy/TenantContext";
import { planNameOf } from "@TenshiJS/billing/Plans";
import { requestLanguage } from "@TenshiJS/i18n/ActiveLanguages";
import type { Language } from "@TenshiJS/i18n/Languages";
import { languageOfUser } from "@TenshiJS/i18n/PersonLanguage";
import { paymentServices } from "@TenshiJS/payments";
import { PaymentError } from "@TenshiJS/payments/PaymentErrors";
import { parseMetadata } from "@TenshiJS/payments/PaymentMetadata";
import { returnUrlsOf } from "@TenshiJS/payments/ReturnUrls";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { organizationDomainService } from "@TenshiJS/builtin/organization/services/OrganizationDomain";
import { FakeProvider } from "@TenshiJS/payments/providers/FakeProvider";
import {
    CHECKOUT_RESULTS, CheckoutPageData, CheckoutResult, CheckoutView, checkoutEvent, checkoutPage, checkoutToken, checkoutTokenMatches,
    closedPage, donePage, messagePage, payableStatus, sentPage,
} from "@TenshiJS/payments/providers/FakeCheckout";

/*
    The checkout pages of the fake payment provider (see tenshi/payments/providers/FakeCheckout.ts for what they are and why).
    Browser pages, not API: they are public routes (the id of a pending payment of the fake provider is the only key) and every
    answer is HTML. A button posts a webhook signed with the secret of the provider to the SAME path a real webhook takes
    (PaymentWebhookService.receive: signature, event stored once, job, subscription), never a shortcut.

      GET  /payments/fake/checkout            the redirect flow
      GET  /payments/fake/checkout/embedded   the embedded flow (the only one that may be put in an iframe)
      GET  /payments/fake/checkout/3ds        3-D Secure
      POST /payments/fake/checkout/:payment/:result   a button (token of the page in the form: CSRF)

    Everything answers 404 while the fake provider is off (PAYMENTS.PROVIDERS.FAKE.ENABLED, read on every request); the production
    guard refuses it to start, so in production these routes do not exist.

    A payment made at the custom domain of a company (return_host, 2.1r.2) goes back to that domain, which is checked again on every page.
*/

const VIEWS: ReadonlyArray<CheckoutView> = ["checkout", "embedded", "3ds"];

/** The origin of an address ("http://localhost:4200/billing" gives "http://localhost:4200"), or null when it is not an address. */
function originOf(address: unknown): string | null {
    try {
        const url = new URL(String(address ?? ""));
        return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
    } catch {
        return null;
    }
}

/** SERVER.CORS.ALLOWED_ORIGINS as origins: who may put the embedded page in an iframe. */
function allowedOrigins(): string[] {
    const list = config.SERVER?.CORS?.ALLOWED_ORIGINS;
    return (Array.isArray(list) ? list : []).map(originOf).filter((origin): origin is string => origin !== null);
}

/** The settings of the fake provider while it is on and can sign (null = the routes answer 404). */
function fakeSettings(): { secret: string } | null {
    const settings = config.PAYMENTS?.PROVIDERS?.FAKE;
    const secret = String(settings?.WEBHOOK_SECRET ?? "");
    return settings?.ENABLED === true && secret !== "" ? { secret } : null;
}

/** The headers every page has: the page is never cached (it carries the token of a payment). */
function pageHeaders(res: Response): void {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
}

/** The custom domain the customer of [payment] comes back to, checked again now: the company may have lost it meanwhile. null: the main domain. */
async function returnDomainOf(payment: Payment | null): Promise<string | null> {
    if (payment === null) return null;
    return organizationDomainService().returnDomainOf(parseMetadata(payment.metadata).return_domain, payment.organization_id ?? null);
}

/**
 * Only the embedded page may be framed, and only by SERVER.CORS.ALLOWED_ORIGINS and the custom domain of the payment ([domain]); its script
 * (the message to the page that opened the iframe) has a nonce. The other pages keep the headers of Helmet; their form may only post to this
 * server and to where the customer comes back (a form-action that follows redirects).
 */
function pageSecurity(res: Response, embedded: boolean, nonce: string, domain: string | null): void {
    if (embedded) {
        res.removeHeader("X-Frame-Options");
        res.setHeader("Content-Security-Policy", [
            "default-src 'none'", "style-src 'unsafe-inline'", `script-src 'nonce-${nonce}'`, "form-action 'self'", "base-uri 'none'",
            `frame-ancestors ${["'self'", ...allowedOrigins(), ...(domain !== null ? [`https://${domain}`] : [])].join(" ")}`,
        ].join("; "));
        return;
    }
    const current = res.getHeader("Content-Security-Policy");
    if (typeof current !== "string") return;
    const targets = Object.values(returnUrlsOf(domain)).map(originOf).filter((origin): origin is string => origin !== null);
    const directives = current.split(";").map(item => item.trim()).filter(item => item !== "" && !/^form-action\s/i.test(item));
    directives.push(`form-action ${["'self'", ...new Set(targets)].join(" ")}`);
    res.setHeader("Content-Security-Policy", directives.join("; "));
}

function send(res: Response, status: number, body: string): Response {
    return res.status(status).type("html").send(body);
}

export default class FakeCheckoutController {
    /** The payment of the fake provider that a page of [view] can show, or null. */
    private async find(id: string, view: CheckoutView): Promise<Payment | null> {
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return null;
        const payment = await withoutTenant("fake checkout", () => paymentServices().payments.payments.findForProvider("fake", id, null));
        if (!payment || payment.provider !== "fake") return null;
        // The 3-D Secure screen belongs to the direct flow; the other two to the hosted flows
        const kinds = view === "3ds" ? ["direct"] : ["redirect", "embedded"];
        return kinds.includes(payment.flow) ? payment : null;
    }

    /** The language of a page: the one of the person who pays (the language of the app, not of the browser); without a payment, the browser's. */
    private async languageOf(req: Request, payment: Payment | null): Promise<Language> {
        return payment?.user_id ? languageOfUser(payment.user_id) : requestLanguage(req.headers["accept-language"]);
    }

    /** What the page of [payment] shows, in [language]. */
    private async dataOf(payment: Payment, language: Language): Promise<CheckoutPageData> {
        const credits = Number(parseMetadata(payment.metadata).credits);
        return { language, providerPaymentId: String(payment.provider_payment_id), reference: payment.reference, amount: Number(payment.amount),
                 currency: payment.currency, planName: await planNameOf(payment.plan_code, language),
                 credits: payment.purpose === "credit_pack" && credits > 0 ? credits : null };
    }

    /** GET of one of the three pages. */
    async page(req: Request, res: Response, view: CheckoutView): Promise<Response> {
        pageHeaders(res);
        const settings = fakeSettings();
        const payment = settings === null ? null : await this.find(String(req.query?.payment ?? ""), view);
        pageSecurity(res, view === "embedded", randomBytes(16).toString("base64"), await returnDomainOf(payment));
        const language = await this.languageOf(req, payment);
        if (settings === null) return send(res, 404, messagePage(language, "off"));
        if (!payment) return send(res, 404, messagePage(language, "notFound"));
        const data = await this.dataOf(payment, language);
        if (payment.status !== payableStatus(view)) return send(res, 200, closedPage(data, payment.status));
        return send(res, 200, checkoutPage(view, data, checkoutToken(settings.secret, data.providerPaymentId)));
    }

    /** POST /payments/fake/checkout/:payment/:result: a button of a page. */
    async press(req: Request, res: Response): Promise<Response> {
        const nonce = randomBytes(16).toString("base64");
        const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
        const view = VIEWS.find(item => item === body.view) ?? "checkout";
        pageHeaders(res);
        const settings = fakeSettings();
        const payment = settings === null ? null : await this.find(String(req.params?.payment ?? ""), view);
        const domain = await returnDomainOf(payment);
        pageSecurity(res, view === "embedded", nonce, domain);
        const language = await this.languageOf(req, payment);
        if (settings === null) return send(res, 404, messagePage(language, "off"));
        if (!payment) return send(res, 404, messagePage(language, "notFound"));
        const data = await this.dataOf(payment, language);
        if (!checkoutTokenMatches(settings.secret, data.providerPaymentId, body.token)) {
            return send(res, 403, messagePage(language, "expired"));
        }
        const result = CHECKOUT_RESULTS[view].find(item => item === req.params?.result) as CheckoutResult | undefined;
        if (result === undefined) return send(res, 400, messagePage(language, "invalid"));
        if (payment.status !== payableStatus(view)) return send(res, 409, closedPage(data, payment.status));

        // The webhook a real provider would send, signed and received like any other (a second click is a duplicate event)
        const event = checkoutEvent(result, data);
        if (event !== null) {
            const signed = FakeProvider.signedWebhook(settings.secret, event);
            try {
                await paymentServices().webhooks.receive("fake", { rawBody: Buffer.from(signed.body), headers: signed.headers });
            } catch (error) {
                if (error instanceof PaymentError) {
                    await insertLogBackend("press", "FakeCheckoutController", `The webhook of the test payment was refused: ${error.message}`, 400, "WARN", null, null);
                    return send(res, 400, messagePage(language, "refused"));
                }
                throw error;
            }
        }

        if (view === "embedded") return send(res, 200, sentPage(data, result, originOf(domain !== null ? `https://${domain}` : config.COMPANY?.FRONT_END_HOST), nonce));
        const urls = returnUrlsOf(domain, payment.reference);
        const back = result === "cancel" ? urls.cancelUrl : urls.returnUrl;
        if (back === "") return send(res, 200, donePage(language, result, false));
        res.setHeader("Location", back);
        return send(res, 303, donePage(language, result, true));
    }
}
