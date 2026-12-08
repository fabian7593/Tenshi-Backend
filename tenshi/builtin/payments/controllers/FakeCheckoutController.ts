import { randomBytes } from "crypto";
import { Request, Response } from "@TenshiJS/modules/index";
import { config } from "@TenshiJS/index";
import { Payment } from "@TenshiJS/entity/Payment";
import { withoutTenant } from "@TenshiJS/tenancy/TenantContext";
import { getPlan } from "@TenshiJS/billing/Plans";
import { paymentServices } from "@TenshiJS/payments";
import { PaymentError } from "@TenshiJS/payments/PaymentErrors";
import { withReference } from "@TenshiJS/payments/PaymentService";
import { FakeProvider } from "@TenshiJS/payments/providers/FakeProvider";
import {
    CHECKOUT_RESULTS, CheckoutPageData, CheckoutResult, CheckoutView, checkoutEvent, checkoutPage, checkoutToken, checkoutTokenMatches,
    closedPage, messagePage, payableStatus, sentPage,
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

/**
 * Only the embedded page may be framed, and only by SERVER.CORS.ALLOWED_ORIGINS (frame-ancestors); its script (the message to the
 * page that opened the iframe) has a nonce. The other pages keep the headers of Helmet; their form may only post to this server and
 * to where the customer comes back (a form-action that follows redirects).
 */
function pageSecurity(res: Response, embedded: boolean, nonce: string): void {
    if (embedded) {
        res.removeHeader("X-Frame-Options");
        res.setHeader("Content-Security-Policy", [
            "default-src 'none'", "style-src 'unsafe-inline'", `script-src 'nonce-${nonce}'`, "form-action 'self'", "base-uri 'none'",
            `frame-ancestors ${["'self'", ...allowedOrigins()].join(" ")}`,
        ].join("; "));
        return;
    }
    const current = res.getHeader("Content-Security-Policy");
    if (typeof current !== "string") return;
    const targets = [originOf(config.PAYMENTS?.RETURN_URL), originOf(config.PAYMENTS?.CANCEL_URL)].filter((origin): origin is string => origin !== null);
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

    private async dataOf(payment: Payment): Promise<CheckoutPageData> {
        const plan = await getPlan(payment.plan_code);
        return { providerPaymentId: String(payment.provider_payment_id), reference: payment.reference, amount: Number(payment.amount),
                 currency: payment.currency, planName: plan?.name ?? null };
    }

    /** GET of one of the three pages. */
    async page(req: Request, res: Response, view: CheckoutView): Promise<Response> {
        const nonce = randomBytes(16).toString("base64");
        pageHeaders(res);
        pageSecurity(res, view === "embedded", nonce);
        const settings = fakeSettings();
        if (settings === null) return send(res, 404, messagePage("Not found", "The test provider is off."));
        const id = String(req.query?.payment ?? "");
        const payment = await this.find(id, view);
        if (!payment) return send(res, 404, messagePage("Not found", "There is no test payment with that id."));
        const data = await this.dataOf(payment);
        if (payment.status !== payableStatus(view)) return send(res, 200, closedPage(data, payment.status));
        return send(res, 200, checkoutPage(view, data, checkoutToken(settings.secret, data.providerPaymentId)));
    }

    /** POST /payments/fake/checkout/:payment/:result: a button of a page. */
    async press(req: Request, res: Response): Promise<Response> {
        const nonce = randomBytes(16).toString("base64");
        const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
        const view = VIEWS.find(item => item === body.view) ?? "checkout";
        pageHeaders(res);
        pageSecurity(res, view === "embedded", nonce);
        const settings = fakeSettings();
        if (settings === null) return send(res, 404, messagePage("Not found", "The test provider is off."));

        const id = String(req.params?.payment ?? "");
        const payment = await this.find(id, view);
        if (!payment) return send(res, 404, messagePage("Not found", "There is no test payment with that id."));
        const data = await this.dataOf(payment);
        if (!checkoutTokenMatches(settings.secret, data.providerPaymentId, body.token)) {
            return send(res, 403, messagePage("Not allowed", "This page does not belong to this payment or has expired. Open the checkout again."));
        }
        const result = CHECKOUT_RESULTS[view].find(item => item === req.params?.result) as CheckoutResult | undefined;
        if (result === undefined) return send(res, 400, messagePage("Not valid", "That button does not exist on this page."));
        if (payment.status !== payableStatus(view)) return send(res, 409, closedPage(data, payment.status));

        // The webhook a real provider would send, signed and received like any other (a second click is a duplicate event)
        const event = checkoutEvent(result, data);
        if (event !== null) {
            const signed = FakeProvider.signedWebhook(settings.secret, event);
            try {
                await paymentServices().webhooks.receive("fake", { rawBody: Buffer.from(signed.body), headers: signed.headers });
            } catch (error) {
                if (error instanceof PaymentError) return send(res, 400, messagePage("Not accepted", error.message));
                throw error;
            }
        }

        if (view === "embedded") return send(res, 200, sentPage(data, result, originOf(config.COMPANY?.FRONT_END_HOST), nonce));
        const back = withReference(String(result === "cancel" ? config.PAYMENTS.CANCEL_URL : config.PAYMENTS.RETURN_URL), payment.reference);
        if (back === "") return send(res, 200, messagePage(result === "cancel" ? "Payment canceled" : "Payment sent", "You can go back to the application."));
        res.setHeader("Location", back);
        return send(res, 303, messagePage("Redirecting", "Going back to the application."));
    }
}
