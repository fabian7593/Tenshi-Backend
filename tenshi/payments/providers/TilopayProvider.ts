import { PaymentProviderConfig } from "tenshi/config/ConfigManager";
import { PaymentError } from "tenshi/payments/PaymentErrors";
import { callProvider, PaymentFetch } from "tenshi/payments/PaymentHttp";
import { currencyDecimals, fromDecimalString, toDecimalString } from "tenshi/payments/Money";
import { IPaymentProvider, PaymentProviderOptions } from "tenshi/payments/providers/IPaymentProvider";
import {
    CreatePaymentInput, PaymentCapabilities, PaymentLookup, ProviderPaymentLookup, ProviderPaymentResult, ProviderPaymentState,
    ProviderRefundLookup, ProviderRefundResult, ProviderWebhookEvent, RefundInput, RefundLookup, WebhookRequest,
} from "tenshi/payments/PaymentTypes";

/*
    Tilopay (Costa Rica), written from its PUBLIC documentation only, consulted on 2026-11-24 and checked
    again on 2026-11-30 against its OpenAPI (info.version v1: login, loginSdk, processPayment, consult,
    processModification with the same fields; the pages say "Last verified 2026-10-20" / "2026-10-22"):
      - OpenAPI:                 https://tilopay.com/developers/openapi.json
      - processPayment:          https://tilopay.com/en/developers/api/hosted-payment-page/process-payment
      - consult / modification:  https://tilopay.com/en/developers/api/procesos-operativos (consult, process-modification)
      - webhooks:                https://tilopay.com/en/developers/api/webhooks
      - JavaScript SDK:          https://tilopay.com/en/developers/sdk

    One host for test and production: https://app.tilopay.com (the credentials decide the mode; there
    are no shared sandbox credentials: each developer registers to get theirs).

      login          POST /api/v1/login      { apiuser, password }        -> { access_token, expires_in } (Bearer)
      redirect flow  POST /api/v1/processPayment (Bearer)                 -> { type: "100", url }: the hosted page
      embedded flow  POST /api/v1/loginSdk   { apiuser, password, key }   -> the token of Tilopay.Init() in the browser
      confirm        POST /api/v1/consult    { key, orderNumber }         -> response[]: code "1" = approved
      refund         POST /api/v1/processModification { orderNumber, type: "2", amount, key } -> ReasonCode "1101" = approved

    Embedded (the SDK): the browser loads https://app.tilopay.com/sdk/v2/sdk_tpay.min.js and calls
    Tilopay.Init({ token: <sdk_token of the next action>, currency, amount, orderNumber: <payment.reference>,
    capture: 1, subscription: 0, redirect: <PAYMENTS.RETURN_URL>, billTo... }) and then Tilopay.startPayment().
    The card fields live in the page but are read by Tilopay's SDK (PCI: never sent to this server). The
    SDK handles 3-D Secure. The result arrives at the redirect url and is confirmed here with consult.

    WHY WEBHOOKS ARE ONLY A HINT ("confirm_by_api"): Tilopay's only authenticity mechanism is the
    OrderHash, and its algorithm is not public. So nothing in a webhook (or in the redirect query) is
    trusted: the order number is read from it and the payment is read again from POST /api/v1/consult
    before any state changes. Purchases get one webhook attempt (no retry): the reconciliation job and
    POST /me/payments/:id/confirm cover a lost one.

    PENDING CONFIRMATION WITH TILOPAY SUPPORT (not in the public docs; do not rely on it until confirmed):
      - the OrderHash algorithm (to verify webhooks and the redirect query without calling consult);
      - the payload of the processPayment webhook (field names: this adapter looks for orderNumber,
        order or OrderNumber, and code / tpt when present);
      - the meaning of every "code" of consult beyond "1" (approved): any other code is treated as
        declined; an order without rows as still pending;
      - whether processModification accepts partial refunds (amount is sent; the docs do not say);
      - the format of "amount" in the consult answer (a decimal text like "1.00" is assumed);
      - the accepted currencies (the docs show USD, CRC, GTQ) and which billTo fields may be empty.
*/

/** What processModification answers when the refund was approved (the docs: "1101 = approved"). */
const REFUND_APPROVED_CODE = "1101";

/** A value of a webhook body, JSON or form, under any of [names]. */
function firstValue(body: Record<string, any>, names: string[]): string | null {
    for (const name of names) {
        const value = body[name];
        if (value !== undefined && value !== null && String(value).trim() !== "") return String(value).trim();
    }
    return null;
}

/** The body of a webhook as an object: JSON, or a form (application/x-www-form-urlencoded). */
function readBody(rawBody: Buffer): Record<string, any> {
    const text = rawBody.toString("utf8").trim();
    try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object") return parsed;
    } catch {
        // Not JSON: read it as a form below
    }
    return Object.fromEntries(new URLSearchParams(text));
}

export class TilopayProvider implements IPaymentProvider {
    readonly name = "tilopay";
    private readonly apiUrl: string;
    private readonly timeoutMs: number;
    private readonly fetchImpl: PaymentFetch;
    private readonly now: () => number;
    private token: { value: string; expiresAt: number } | null = null;

    constructor(private readonly settings: PaymentProviderConfig, options: PaymentProviderOptions) {
        this.apiUrl = String(settings.API_URL || "https://app.tilopay.com").replace(/\/+$/, "");
        this.timeoutMs = options.timeoutMs;
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.now = options.now ?? Date.now;
    }

    capabilities(): PaymentCapabilities {
        return { flows: ["redirect", "embedded"], refunds: true, partialRefunds: true, subscriptions: false,
                 recurringCharges: false, setupPaymentMethod: false, webhooks: "confirm_by_api" };
    }

    //*************************************** */
    //   HTTP
    //*************************************** */

    private post(path: string, json: unknown, bearer: string | null): Promise<any> {
        const headers: Record<string, string> = bearer ? { Authorization: `Bearer ${bearer}` } : {};
        return callProvider(`${this.apiUrl}${path}`, { method: "POST", headers, json, timeoutMs: this.timeoutMs, provider: "Tilopay" }, this.fetchImpl);
    }

    /** The credentials of the API user (Admin panel, Platform integrations). */
    private credentials(): { apiuser: string; password: string } {
        return { apiuser: String(this.settings.API_USER ?? ""), password: String(this.settings.API_PASSWORD ?? "") };
    }

    /** The API token (POST /api/v1/login), reused until a minute before it expires. */
    private async apiToken(): Promise<string> {
        if (this.token !== null && this.token.expiresAt > this.now()) return this.token.value;
        const answer = await this.post("/api/v1/login", this.credentials(), null);
        if (typeof answer.access_token !== "string" || answer.access_token === "") {
            throw new PaymentError("provider_error", "Tilopay answered no API token: check API_USER and API_PASSWORD");
        }
        const seconds = Number(answer.expires_in) > 0 ? Number(answer.expires_in) : 300;
        this.token = { value: answer.access_token, expiresAt: this.now() + Math.max(0, seconds - 60) * 1000 };
        return this.token.value;
    }

    private apiKey(): string {
        return String(this.settings.API_KEY ?? "");
    }

    //*************************************** */
    //   Start a payment
    //*************************************** */

    async createPayment(input: CreatePaymentInput): Promise<ProviderPaymentResult> {
        if (input.flow === "redirect") return this.createHostedPayment(input);
        if (input.flow === "embedded") return this.createSdkSession(input);
        throw new PaymentError("flow_not_supported", `Tilopay is available for the redirect and embedded flows, not ${input.flow}`);
    }

    /**
     * The hosted payment page. Our reference is the orderNumber: it is how consult finds the payment
     * later. The billTo* fields are required by the API: the customer's name and email come from the
     * account, the address from the settings BILL_TO_* (a backend usually does not ask for an address).
     */
    private async createHostedPayment(input: CreatePaymentInput): Promise<ProviderPaymentResult> {
        if (!input.customer.email) {
            throw new PaymentError("invalid_request", "Tilopay needs the customer's email (billToEmail): the account has none");
        }
        const setting = (key: string) => String(this.settings[key] ?? "");
        const answer = await this.post("/api/v1/processPayment", {
            redirect: input.returnUrl,
            key: this.apiKey(),
            amount: toDecimalString(input.amount, input.currency),
            currency: input.currency,
            orderNumber: input.reference,
            capture: "1",
            subscription: "0",
            platform: setting("PLATFORM") || "tenshi",
            billToFirstName: input.customer.firstName || setting("BILL_TO_FIRST_NAME"),
            billToLastName: input.customer.lastName || setting("BILL_TO_LAST_NAME"),
            billToAddress: setting("BILL_TO_ADDRESS"),
            billToAddress2: setting("BILL_TO_ADDRESS2"),
            billToCity: setting("BILL_TO_CITY"),
            billToState: setting("BILL_TO_STATE"),
            billToZipPostCode: setting("BILL_TO_ZIP"),
            billToCountry: setting("BILL_TO_COUNTRY"),
            billToTelephone: setting("BILL_TO_TELEPHONE"),
            billToEmail: input.customer.email,
            // Sent back on the redirect: only our ids (base64, as the docs recommend)
            returnData: Buffer.from(JSON.stringify({ payment_id: input.paymentId, reference: input.reference })).toString("base64"),
            token_version: "v2",
        }, await this.apiToken());
        if (String(answer.type) !== "100" || typeof answer.url !== "string" || answer.url === "") {
            throw new PaymentError("provider_error", `Tilopay did not create the payment page (type ${String(answer.type ?? "?").slice(0, 10)})`);
        }
        // Tilopay gives no id at this point: the order number (our reference) identifies it
        return { providerPaymentId: input.reference, status: "pending", nextAction: { type: "redirect", url: answer.url } };
    }

    /**
     * The embedded flow: a token for Tilopay.Init() of the browser SDK (see the comment at the top). The
     * front end must pass orderNumber = the payment's reference, so consult finds it afterwards.
     */
    private async createSdkSession(input: CreatePaymentInput): Promise<ProviderPaymentResult> {
        const answer = await this.post("/api/v1/loginSdk", { ...this.credentials(), key: this.apiKey() }, null);
        if (typeof answer.access_token !== "string" || answer.access_token === "") {
            throw new PaymentError("provider_error", "Tilopay answered no SDK token: check API_USER, API_PASSWORD and API_KEY");
        }
        const expiresIn = Number(answer.expires_in);
        return {
            providerPaymentId: input.reference,
            status: "pending",
            nextAction: { type: "embedded", provider: this.name, sdk_token: answer.access_token, expires_in: Number.isFinite(expiresIn) ? expiresIn : null },
        };
    }

    //*************************************** */
    //   Read, confirm, cancel, refund
    //*************************************** */

    /**
     * Reads the order from POST /api/v1/consult (by our reference, the orderNumber). An approved row
     * (code "1") means paid; rows without approval mean declined; no rows mean it is still pending.
     */
    async retrievePayment(_providerPaymentId: string, reference: string): Promise<ProviderPaymentState> {
        const answer = await this.post("/api/v1/consult", { key: this.apiKey(), orderNumber: reference }, await this.apiToken());
        const rows: any[] = Array.isArray(answer.response) ? answer.response : [];
        if (rows.length === 0) return { status: "pending" };
        const approved = rows.find(row => String(row?.code) === "1");
        if (approved) {
            const currency = typeof approved.currency === "string" ? approved.currency.toUpperCase() : null;
            return { status: "succeeded", amount: currency ? this.amountOf(approved.amount, currency) : null, currency };
        }
        const last = rows[rows.length - 1];
        return { status: "failed", failureReason: String(last?.response ?? last?.description ?? `code_${String(last?.code ?? "unknown")}`).slice(0, 200) };
    }

    /** "1.00" (or 1) in [currency] as minor units; null when it is not a plain amount. */
    private amountOf(value: unknown, currency: string): number | null {
        try {
            const text = typeof value === "number" ? value.toFixed(currencyDecimals(currency)) : String(value ?? "");
            return fromDecimalString(text, currency);
        } catch {
            return null;
        }
    }

    /** Tilopay has no step after the customer pays: the order is read again. */
    async confirmPayment(providerPaymentId: string, reference: string): Promise<ProviderPaymentState> {
        return this.retrievePayment(providerPaymentId, reference);
    }

    /** A hosted page that is never paid just expires: there is nothing to cancel at Tilopay. */
    async cancelPayment(): Promise<void> {
        // Nothing to do at Tilopay
    }

    /** processModification type "2" (refund) of the order; ReasonCode "1101" means approved. */
    async refund(input: RefundInput): Promise<ProviderRefundResult> {
        const answer = await this.post("/api/v1/processModification", {
            orderNumber: input.reference, type: "2", amount: toDecimalString(input.amount, input.currency), key: this.apiKey(),
        }, await this.apiToken());
        const providerRefundId = answer.transactionId !== undefined && answer.transactionId !== null ? String(answer.transactionId) : null;
        if (String(answer.type) === "100" && String(answer.ReasonCode) === REFUND_APPROVED_CODE) {
            return { providerRefundId, status: "succeeded" };
        }
        const reason = answer.ReasonCodeDescription ?? answer.message ?? `type_${String(answer.type ?? "unknown")}`;
        return { providerRefundId, status: "failed", failureReason: String(reason).slice(0, 200) };
    }

    //*************************************** */
    //   Reconciliation
    //*************************************** */

    /**
     * A payment whose answer was lost: consult by our reference (the orderNumber). No rows means
     * Tilopay never charged that order (the customer never got the page or the SDK token).
     */
    async findPayment(lookup: PaymentLookup): Promise<ProviderPaymentLookup> {
        const answer = await this.post("/api/v1/consult", { key: this.apiKey(), orderNumber: lookup.reference }, await this.apiToken());
        if (!Array.isArray(answer.response) || answer.response.length === 0) return { found: false };
        return { found: true, providerPaymentId: lookup.reference, ...(await this.retrievePayment(lookup.reference, lookup.reference)) };
    }

    /**
     * Tilopay has no idempotency key and its public documentation has no way to read a refund: this
     * cannot tell, so it throws. The refund stays unknown with its amount reserved (nothing is
     * refunded twice) until an admin checks the Tilopay panel (POST /payments/:id/refunds/:refundId/resolve).
     */
    async findRefund(_lookup: RefundLookup): Promise<ProviderRefundLookup> {
        throw new PaymentError("provider_error",
            "Tilopay cannot be asked about a refund: check it in the Tilopay panel and resolve it with POST /payments/:id/refunds/:refundId/resolve");
    }

    //*************************************** */
    //   Webhooks (only a hint: see the top)
    //*************************************** */

    /**
     * Cannot verify the request (the OrderHash algorithm is not public), so it only says WHICH order to
     * read again: needsConfirmation makes the service call consult before anything changes.
     */
    async parseWebhook(request: WebhookRequest): Promise<ProviderWebhookEvent[]> {
        const body = readBody(request.rawBody);
        const orderNumber = firstValue(body, ["orderNumber", "order", "OrderNumber", "order_number"]);
        if (orderNumber === null) {
            throw new PaymentError("invalid_request", "The Tilopay webhook has no order number (orderNumber or order)");
        }
        const code = firstValue(body, ["code"]);
        const transaction = firstValue(body, ["tpt", "tilopay-transaction", "tilopayTransaction"]);
        return [{
            eventId: `tilopay:${orderNumber}:${code ?? "x"}:${transaction ?? ""}`.slice(0, 255),
            type: "tilopay.notification",
            kind: "payment",
            status: null,
            reference: orderNumber,
            providerPaymentId: orderNumber,
            needsConfirmation: true,
        }];
    }
}
