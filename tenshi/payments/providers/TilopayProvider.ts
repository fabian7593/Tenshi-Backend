import { PaymentProviderConfig } from "tenshi/config/ConfigManager";
import { isAmbiguousProviderError, PaymentError } from "tenshi/payments/PaymentErrors";
import { callProvider, PaymentFetch } from "tenshi/payments/PaymentHttp";
import { currencyDecimals, fromDecimalString, toDecimalString } from "tenshi/payments/Money";
import { IPaymentProvider, PaymentProviderOptions } from "tenshi/payments/providers/IPaymentProvider";
import {
    CreatePaymentInput, PaymentCapabilities, PaymentLookup, ProviderPaymentLookup, ProviderPaymentResult, ProviderPaymentState,
    ProviderRefundLookup, ProviderRefundResult, ProviderWebhookEvent, RefundInput, RefundLookup, SetupReturnInput, WebhookRequest,
    PaymentCustomer, SetupConfirmInput, SetupConfirmResult, SetupStartInput, SetupStartResult,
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
    The card on file (tokenization), read from its public pages on 2026-12-06:
      - processTokenize:         https://tilopay.com/developers/api/cof/process-tokenize
      - processRecurrentPayment: https://tilopay.com/en/developers/api/cof/realizar-cobro
      - card-remove:             the page "Remove card" of the same section (POST /api/v1/user/card-remove { key, email, token })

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

    THE CARD ON FILE (Tenshi charges every period; the plans live only in Tenshi, never as Tilopay recurring plans):
      tokenize       POST /api/v1/processTokenize { redirect, key, email, language, firstname, lastname, token_version: "v2" } (Bearer)
                     -> { type: "100", url }: the hosted page that saves the card. Back at "redirect" the query carries token and crd
                     (the masked card; only with code = 1), brand and last-digits. Tilopay may charge USD 0.10 to validate the
                     card and return it at once (its SDK InitTokenize does): the docs of Tenshi say it.
      charge         POST /api/v1/processRecurrentPayment { key, amount, currency, orderNumber, capture, email, card } (Bearer)
                     -> { type: "200", response: "1" = approved, auth, tpt, order_id, ... }. The API has no idempotency key: a charge
                     that gets no clear answer is NEVER sent again; the payment waits "unknown" and the reconciliation reads it with
                     consult (by orderNumber = the reference of the payment).
      remove         POST /api/v1/user/card-remove { key, email, token } when the subscription ends or the account is erased.
      what is kept   payment_method_ref = "<token>|<email>" (Tilopay asks for the email that tokenized the card together with the
                     token). Never the card number: only the brand and the last 4 digits (for receipts and notices).
      the truth      what the browser brings back (the query of the redirect) only says WHICH token to charge. The payment is
                     paid when processRecurrentPayment says approved (or consult does), never because of the query.

    PENDING CONFIRMATION WITH TILOPAY SUPPORT (not in the public docs; do not rely on it until confirmed):
      - the OrderHash algorithm (to verify webhooks and the redirect query without calling consult);
      - the payload of the processPayment webhook (field names: this adapter looks for orderNumber,
        order or OrderNumber, and code / tpt when present);
      - the meaning of every "code" of consult beyond "1" (approved): any other code is treated as
        declined; an order without rows as still pending;
      - whether processModification accepts partial refunds (amount is sent; the docs do not say);
      - the format of "amount" in the consult answer (a decimal text like "1.00" is assumed);
      - the accepted currencies (the docs show USD, CRC, GTQ) and which billTo fields may be empty;
      - what HTTP 300 means for processRecurrentPayment (a declined card or an error?): this adapter treats it as "no clear answer",
        so the payment waits for consult instead of being failed on a guess;
      - whether the USD 0.10 validation of processTokenize can be turned off for a merchant;
      - whether a saved token can be checked without charging it: a trial setup (amount 0) charges nothing, so today it trusts the
        token of the redirect query, and a forged one only gives a trial whose charge fails at its end (past_due, nothing lost).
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
                 recurringCharges: true, setupPaymentMethod: true, webhooks: "confirm_by_api" };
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
        // A recurring price (or a free trial that asks for the card first) saves the card first; the charge comes when it is back
        if (input.flow === "redirect" && (input.setup || input.recurring)) return this.createTokenizePage(input);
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
    //   The card on file
    //*************************************** */

    /** The hosted page that saves the card (processTokenize). Nothing is charged here: the charge is made when the customer is back. */
    private async createTokenizePage(input: CreatePaymentInput): Promise<ProviderPaymentResult> {
        return { providerPaymentId: input.reference, status: "pending", nextAction: { type: "redirect", url: await this.tokenizePageUrl(input.returnUrl, input.customer) } };
    }

    /** The address of the page of Tilopay that saves a card of [customer] and comes back to [returnUrl] (processTokenize). */
    private async tokenizePageUrl(returnUrl: string, customer: PaymentCustomer): Promise<string> {
        if (!customer.email) {
            throw new PaymentError("invalid_request", "Tilopay needs the customer's email to save a card: the account has none");
        }
        const setting = (key: string) => String(this.settings[key] ?? "");
        const answer = await this.post("/api/v1/processTokenize", {
            redirect: returnUrl,
            key: this.apiKey(),
            email: customer.email,
            language: setting("LANGUAGE").toLowerCase() === "en" ? "en" : "es",
            firstname: customer.firstName || setting("BILL_TO_FIRST_NAME") || "Customer",
            lastname: customer.lastName || setting("BILL_TO_LAST_NAME") || "Account",
            token_version: "v2",
        }, await this.apiToken());
        if (String(answer.type) !== "100" || typeof answer.url !== "string" || answer.url === "") {
            throw new PaymentError("provider_error", `Tilopay did not create the page that saves the card (type ${String(answer.type ?? "?").slice(0, 10)})`);
        }
        return answer.url;
    }

    /** 2.1x. Saving a card without charging (POST /me/payment_methods): the same page of Tilopay; the return carries the token. */
    async startSetup(input: SetupStartInput): Promise<SetupStartResult> {
        return { setupRef: null, providerCustomerRef: null, nextAction: { type: "redirect", url: await this.tokenizePageUrl(input.returnUrl, input.customer), provider: this.name } };
    }

    /** 2.1x. The query of the return: code "1" with a token is a saved card (kept as "<token>|<email>"), another code a refusal. */
    async confirmSetup(input: SetupConfirmInput): Promise<SetupConfirmResult> {
        const token = String(input.params.token ?? "").trim();
        const code = String(input.params.code ?? "").trim();
        if (code !== "" && code !== "1") return { status: "failed", reason: `tokenize_code_${code.slice(0, 20)}` };
        if (token === "" || code !== "1") return { status: "pending" };
        if (!input.customer.email) throw new PaymentError("invalid_request", "Tilopay needs the customer's email to keep the saved card");
        const paymentMethodRef = `${token}|${input.customer.email}`;
        if (paymentMethodRef.length > 255) throw new PaymentError("invalid_request", "The token and the email of the card do not fit in 255 characters");
        const method = this.methodOf(input.params);
        return {
            status: "saved", paymentMethodRef, providerCustomerRef: null,
            details: { type: "card", brand: method?.brand ?? null, last4: method?.last4 ?? null, expMonth: null, expYear: null, wallet: null },
        };
    }

    /** "<token>|<email>" (what Tenshi keeps) as the two values Tilopay asks for together. */
    private splitRef(paymentMethodRef: string): { token: string; email: string } {
        const at = paymentMethodRef.indexOf("|");
        if (at <= 0 || at === paymentMethodRef.length - 1) {
            throw new PaymentError("invalid_request", "The saved Tilopay card is not in the expected form (token and email)");
        }
        return { token: paymentMethodRef.slice(0, at), email: paymentMethodRef.slice(at + 1) };
    }

    /** The brand and last 4 digits the return says (never more); null when it says neither. */
    private methodOf(params: Record<string, string>): { brand: string | null; last4: string | null } | null {
        const lastDigits = String(params["last-digits"] ?? params.last_digits ?? params.crd ?? "").replace(/\D/g, "").slice(-4);
        const last4 = /^\d{4}$/.test(lastDigits) ? lastDigits : null;
        const brand = String(params.brand ?? "").trim().slice(0, 30) || null;
        return last4 || brand ? { brand, last4 } : null;
    }

    /**
     * processRecurrentPayment with a saved card. A clear refusal answer (type 200 with another response) is a "failed" result; a failure
     * to talk to Tilopay is thrown as it is (callProvider tells clear refusals from lost answers).
     */
    private async chargeSaved(paymentMethodRef: string, amount: number, currency: string, orderNumber: string): Promise<{ approved: boolean; reason: string | null }> {
        const { token, email } = this.splitRef(paymentMethodRef);
        const answer = await this.post("/api/v1/processRecurrentPayment", {
            key: this.apiKey(), amount: toDecimalString(amount, currency), currency, orderNumber, capture: "1", email, card: token,
        }, await this.apiToken());
        if (String(answer?.type) !== "200") {
            // Not the answer the docs describe for a 200: it cannot be told whether it charged
            throw new PaymentError("provider_unavailable", `Tilopay answered an unexpected type (${String(answer?.type ?? "?").slice(0, 10)}) to the charge of ${orderNumber}`);
        }
        if (String(answer.response) === "1") return { approved: true, reason: null };
        return { approved: false, reason: String(answer.description ?? answer.result ?? `response_${String(answer.response ?? "unknown")}`).slice(0, 200) };
    }

    /** A renewal charged by Tenshi with the card on file (the job of the renewals and its retries). */
    async chargeRecurring(input: CreatePaymentInput & { paymentMethodRef: string }): Promise<ProviderPaymentResult> {
        const charge = await this.chargeSaved(input.paymentMethodRef, input.amount, input.currency, input.reference);
        // Tilopay gives no id for the charge: the order number (our reference) is what consult reads
        return charge.approved
            ? { providerPaymentId: input.reference, status: "succeeded", nextAction: { type: "none" }, paymentMethodRef: input.paymentMethodRef }
            : { providerPaymentId: input.reference, status: "failed", nextAction: { type: "none" }, failureReason: charge.reason };
    }

    /**
     * The customer is back from the page that saved the card: the token of the query is saved and, when there is an amount, charged now.
     * Nothing in the query proves a payment: the answer of processRecurrentPayment does. A charge without a clear answer is "unknown"
     * (never sent again: the reconciliation reads it with consult); the card is kept in the answer so that job can finish the subscription.
     */
    async completeSetupReturn(input: SetupReturnInput): Promise<ProviderPaymentState> {
        const token = String(input.params.token ?? "").trim();
        const code = String(input.params.code ?? "").trim();
        if (code !== "" && code !== "1") return { status: "failed", failureReason: `tokenize_code_${code.slice(0, 20)}` };
        if (token === "" || code !== "1") return { status: "pending" };
        if (!input.customer.email) throw new PaymentError("invalid_request", "Tilopay needs the customer's email to charge the saved card");
        const paymentMethodRef = `${token}|${input.customer.email}`;
        if (paymentMethodRef.length > 255) throw new PaymentError("invalid_request", "The token and the email of the card do not fit in 255 characters");
        const paymentMethod = this.methodOf(input.params);
        if (input.amount === 0) return { status: "succeeded", paymentMethodRef, paymentMethod };
        try {
            const charge = await this.chargeSaved(paymentMethodRef, input.amount, input.currency, input.reference);
            return charge.approved
                ? { status: "succeeded", paymentMethodRef, paymentMethod }
                : { status: "failed", failureReason: charge.reason, paymentMethodRef, paymentMethod };
        } catch (error) {
            if (isAmbiguousProviderError(error)) return { status: "unknown", failureReason: "provider_unavailable", paymentMethodRef, paymentMethod };
            return { status: "failed", failureReason: (error as PaymentError).code, paymentMethodRef, paymentMethod };
        }
    }

    /** Forgets the card at Tilopay (POST /api/v1/user/card-remove). */
    async removePaymentMethod(paymentMethodRef: string): Promise<void> {
        const { token, email } = this.splitRef(paymentMethodRef);
        await this.post("/api/v1/user/card-remove", { key: this.apiKey(), email, token }, await this.apiToken());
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
