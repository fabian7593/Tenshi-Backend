import ConfigManager, { PaymentProviderConfig } from "tenshi/config/ConfigManager";
import { PaymentError } from "tenshi/payments/PaymentErrors";
import { headerValue, parseJsonBody } from "tenshi/payments/PaymentHttp";
import { formatAmount } from "tenshi/payments/Money";
import { randomToken } from "tenshi/security/randomTokens";
import { signatureHeader, timestampedSignatureProblem } from "tenshi/security/HmacSignature";
import { fakeCheckoutUrl } from "tenshi/payments/providers/FakeCheckout";
import { IPaymentProvider, PaymentProviderOptions } from "tenshi/payments/providers/IPaymentProvider";
import {
    CreatePaymentInput, NextAction, PaymentCapabilities, PaymentLookup, PaymentStatus, ProviderPaymentLookup, ProviderPaymentResult,
    ProviderPaymentState, ProviderRefundLookup, ProviderRefundResult, ProviderWebhookEvent, RefundInput, RefundLookup, WebhookRequest,
    SavedMethodDetails, SetupConfirmInput, SetupConfirmResult, SetupStartInput, SetupStartResult,
} from "tenshi/payments/PaymentTypes";

/*
    A payment provider that charges nothing and calls nobody: for development and tests. It has the
    four flows and signs its webhooks like a real provider, so the whole path (start, next action,
    webhook, subscription) can be tried without accounts or keys. The production guard refuses it.

    It keeps what it did by the idempotency key Tenshi sends, so findPayment / findRefund (the
    reconciliation) can look up an operation whose answer was lost.

    Direct flow, by the token the "front end" sends (a real provider's library would make it):
        fake_tok_success       paid at once (also kept as the saved method for renewals)
        fake_tok_3ds           requires_action: the bank asks for 3-D Secure (then a webhook says how it went)
        fake_tok_decline       declined
        fake_tok_timeout: PAID, but the answer is lost (a timeout): the payment stays "unknown"
                               until the reconciliation finds it paid
        fake_tok_unreachable: the request never arrives (a network error): nothing is charged
    Redirect / embedded: pending until a webhook arrives, which the checkout pages of this same backend send when a button is pressed
    (GET /payments/fake/checkout, /embedded and /3ds: see FakeCheckout.ts). Manual: fake transfer instructions.
    Saving a method without charging (a payment of purpose "trial_setup", amount 0): the same tokens; a success also saves the
    method (visa 4242). By redirect, the webhook payment.succeeded may carry data.payment_method_ref, card_brand and card_last4.
    2.1x, a saved payment method (POST /me/payment_methods): the next action sends the person straight back to the return address
    with token=fake_tok_success and one of the test cards of FAKE_SETUP_CARDS, in turn by the id of the new method (a demo shows
    another card each time; the same card twice is the same method). No page of its own. Confirm reads the return: fake_tok_success
    saves a visa 4242 unless the card says otherwise (each card is its own ref: fake_tok_success.<brand>.<last 4>[.<wallet>]),
    fake_tok_decline saves a card that every charge declines (like the Stripe test card 4000 0000 0000 0341), fake_tok_unreachable
    gets no answer, any other token is refused. brand, last-digits, exp_month, exp_year and wallet (apple_pay, google_pay) of the
    return change what is saved.
    Refunds, by the reason: "fake_fail" is refused; "fake_timeout" is REFUNDED but the answer is lost;
    "fake_unreachable" never arrives.

    Webhooks (POST /payments/webhooks/fake), signed with PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET:
        Fake-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">
        { "id": "evt_1", "type": "payment.succeeded", "data": { "payment_id": "fake_pay_...", "reference": "PAY-...", "amount": 700, "currency": "USD" } }
    Types: payment.succeeded, payment.failed, payment.canceled, refund.succeeded (data.refund_amount),
    subscription.renewed, subscription.failed, subscription.canceled (data.subscription_id).
    FakeProvider.signedWebhook() builds one (tests, scripts).
*/

/** The state of the fake payments of this process (what retrievePayment answers). */
const fakeStates = new Map<string, PaymentStatus>();
/** What the fake provider answered for each idempotency key (payments and refunds). */
const paymentsByKey = new Map<string, ProviderPaymentResult>();
const refundsByKey = new Map<string, ProviderRefundResult>();

/** The tokens of the direct flow. */
export const FAKE_TOKENS = Object.freeze({
    SUCCESS: "fake_tok_success", THREE_DS: "fake_tok_3ds", DECLINE: "fake_tok_decline",
    TIMEOUT: "fake_tok_timeout", UNREACHABLE: "fake_tok_unreachable",
});

/** The test cards the fake one saves in turn (Stripe test numbers): what a person would type at the page of a real provider. */
export const FAKE_SETUP_CARDS: ReadonlyArray<{ brand: string; last4: string; wallet: "apple_pay" | "google_pay" | null }> = Object.freeze([
    { brand: "visa", last4: "4242", wallet: null },
    { brand: "mastercard", last4: "4444", wallet: null },
    { brand: "amex", last4: "0005", wallet: null },
    { brand: "visa", last4: "1881", wallet: "google_pay" },
    { brand: "mastercard", last4: "3222", wallet: "apple_pay" },
]);

/** The ref of a saved fake card: its token, plus the card when it is not the visa 4242 of fake_tok_success (one ref per card). */
export function fakeSavedRef(token: string, brand: string, last4: string, wallet: string | null): string {
    if (token !== FAKE_TOKENS.SUCCESS || (brand === "visa" && last4 === "4242" && wallet === null)) return token;
    return [token, brand.toLowerCase().replace(/[^a-z_]/g, "") || "card", last4, wallet].filter(Boolean).join(".");
}

/** The token and the card of a fake ref (fakeSavedRef the other way round). */
export function fakeCardOf(ref: string): { token: string; brand: string; last4: string; wallet: "apple_pay" | "google_pay" | null } {
    const [token, brand, last4, wallet] = String(ref).split(".");
    const known = wallet === "apple_pay" || wallet === "google_pay" ? wallet : null;
    if (brand && /^\d{4}$/.test(last4 ?? "")) return { token, brand, last4, wallet: known };
    return { token, brand: "visa", last4: token === FAKE_TOKENS.DECLINE ? "0341" : "4242", wallet: null };
}

/** The reasons of a refund that simulate the provider (the rest are refunded at once). */
export const FAKE_REFUND_REASONS = Object.freeze({ FAIL: "fake_fail", TIMEOUT: "fake_timeout", UNREACHABLE: "fake_unreachable" });

const EVENT_STATUS: Record<string, PaymentStatus> = {
    "payment.succeeded": "succeeded",
    "payment.failed": "failed",
    "payment.canceled": "canceled",
};

/** The error a real provider gives when its answer never arrives. */
function lostAnswer(): PaymentError {
    return new PaymentError("provider_unavailable", "The fake provider failed: no answer in time (simulated timeout)");
}

function unreachable(): PaymentError {
    return new PaymentError("provider_unavailable", "The fake provider failed: it cannot be reached (simulated)");
}

export class FakeProvider implements IPaymentProvider {
    readonly name = "fake";
    private readonly now: () => number;

    constructor(private readonly settings: PaymentProviderConfig, options: PaymentProviderOptions) {
        this.now = options.now ?? Date.now;
    }

    /** Where the pages of its checkout are: CHECKOUT_URL, or the ones this same backend serves (see FakeCheckout.ts). */
    private get checkoutUrl(): string {
        return fakeCheckoutUrl(this.settings, ConfigManager.getInstance().getConfig().COMPANY?.BACKEND_HOST);
    }

    capabilities(): PaymentCapabilities {
        return { flows: ["direct", "redirect", "embedded", "manual"], refunds: true, partialRefunds: true,
                 subscriptions: false, recurringCharges: true, setupPaymentMethod: true, webhooks: "signed" };
    }

    async createPayment(input: CreatePaymentInput): Promise<ProviderPaymentResult> {
        const token = input.flow === "direct" ? input.paymentMethodToken ?? null : null;
        return this.once(input.idempotencyKey, token, () => {
            const id = `fake_pay_${randomToken(12)}`;
            const secret = `${id}_secret_fake`;
            switch (input.flow) {
                case "direct":
                    return this.charge(id, token);
                case "redirect":
                    return this.pending(id, { type: "redirect", url: `${this.checkoutUrl}?payment=${id}&reference=${encodeURIComponent(input.reference)}` });
                case "embedded":
                    return this.pending(id, { type: "embedded", provider: this.name, client_secret: secret, iframe_url: `${this.checkoutUrl}/embedded?payment=${id}` });
                default:
                    return this.pending(id, {
                        type: "manual_instructions", method: "FAKE_TRANSFER", reference: input.reference, amount: input.amount, currency: input.currency,
                        amount_display: formatAmount(input.amount, input.currency),
                        instructions: { text: "Fake manual payment: upload any receipt, an admin approves it." },
                        upload_url: `/me/payments/${input.paymentId}/proof`,
                    });
            }
        });
    }

    async chargeRecurring(input: CreatePaymentInput & { paymentMethodRef: string }): Promise<ProviderPaymentResult> {
        // A saved card charges by its token (fakeCardOf)
        const token = fakeCardOf(input.paymentMethodRef).token;
        return this.once(input.idempotencyKey, token, () => this.charge(`fake_pay_${randomToken(12)}`, token, input.paymentMethodRef));
    }

    /** 2.1x. No page of its own: the person goes straight back to the return address, with the token of a card that pays. */
    async startSetup(input: SetupStartInput): Promise<SetupStartResult> {
        let url = input.returnUrl;
        try {
            const address = new URL(input.returnUrl);
            address.searchParams.set("token", FAKE_TOKENS.SUCCESS);
            const card = FAKE_SETUP_CARDS[Math.abs(Math.trunc(Number(input.methodId) || 0)) % FAKE_SETUP_CARDS.length];
            address.searchParams.set("brand", card.brand);
            address.searchParams.set("last-digits", card.last4);
            if (card.wallet) address.searchParams.set("wallet", card.wallet);
            url = address.toString();
        } catch {
            // No return address configured (PAYMENTS.RETURN_URL): the front end confirms with the token itself
        }
        return { setupRef: null, providerCustomerRef: null, nextAction: { type: "redirect", url, provider: this.name } };
    }

    /** 2.1x. The token of the return decides: see the comment at the top. */
    async confirmSetup(input: SetupConfirmInput): Promise<SetupConfirmResult> {
        const token = String(input.params.token ?? "").trim();
        if (token === "") return { status: "pending" };
        if (token === FAKE_TOKENS.UNREACHABLE) throw unreachable();
        if (token !== FAKE_TOKENS.SUCCESS && token !== FAKE_TOKENS.DECLINE) return { status: "failed", reason: "card_not_saved" };
        const digits = String(input.params["last-digits"] ?? input.params.last4 ?? "").replace(/\D/g, "").slice(-4);
        const walletParam = String(input.params.wallet ?? "");
        const wallet = walletParam === "apple_pay" || walletParam === "google_pay" ? walletParam : null;
        const month = Number(input.params.exp_month ?? 12);
        const year = Number(input.params.exp_year ?? new Date(this.now()).getUTCFullYear() + 3);
        const brand = String(input.params.brand ?? "").trim().slice(0, 30) || "visa";
        const last4 = /^\d{4}$/.test(digits) ? digits : token === FAKE_TOKENS.DECLINE ? "0341" : "4242";
        return {
            status: "saved", paymentMethodRef: fakeSavedRef(token, brand, last4, wallet), providerCustomerRef: null,
            details: {
                type: wallet ? "wallet" : "card", wallet, brand, last4,
                expMonth: Number.isInteger(month) && month >= 1 && month <= 12 ? month : 12,
                expYear: Number.isInteger(year) && year >= 2000 && year <= 2200 ? year : new Date(this.now()).getUTCFullYear() + 3,
            },
        };
    }

    /** 2.1x. The card of a saved fake ref (its brand and last 4 travel in the ref); null for a ref that is not a fake card. */
    async describeSavedMethod(paymentMethodRef: string): Promise<SavedMethodDetails | null> {
        const card = fakeCardOf(paymentMethodRef);
        if (card.token !== FAKE_TOKENS.SUCCESS && card.token !== FAKE_TOKENS.DECLINE) return null;
        return { type: card.wallet ? "wallet" : "card", wallet: card.wallet, brand: card.brand, last4: card.last4,
                 expMonth: 12, expYear: new Date(this.now()).getUTCFullYear() + 3 };
    }

    /**
     * Does [work], remembers it by its idempotency key (for findPayment), and simulates the lost
     * answers of the timeout and unreachable tokens.
     */
    private once(idempotencyKey: string, token: string | null, work: () => ProviderPaymentResult): ProviderPaymentResult {
        if (token === FAKE_TOKENS.UNREACHABLE) throw unreachable();
        const result = work();
        paymentsByKey.set(idempotencyKey, result);
        if (result.providerPaymentId) fakeStates.set(result.providerPaymentId, result.status);
        if (token === FAKE_TOKENS.TIMEOUT) throw lostAnswer();
        return result;
    }

    /** The direct flow: the outcome is chosen by the token; [ref] is the saved card it charges, when it is one. */
    private charge(id: string, token: string | null, ref: string | null = token): ProviderPaymentResult {
        if (token === FAKE_TOKENS.SUCCESS || token === FAKE_TOKENS.TIMEOUT) {
            const card = fakeCardOf(ref ?? token);
            return { providerPaymentId: id, status: "succeeded", nextAction: { type: "none" }, paymentMethodRef: ref ?? token,
                     paymentMethod: { brand: card.brand, last4: card.last4 } };
        }
        if (token === FAKE_TOKENS.THREE_DS) {
            return { providerPaymentId: id, status: "requires_action",
                     nextAction: { type: "authenticate", provider: this.name, client_secret: `${id}_secret_fake`, url: `${this.checkoutUrl}/3ds?payment=${id}` } };
        }
        if (token === FAKE_TOKENS.DECLINE) {
            return { providerPaymentId: id, status: "failed", nextAction: { type: "none" }, failureReason: "card_declined" };
        }
        throw new PaymentError("invalid_request",
            `Unknown fake payment token: send payment_method_token ${FAKE_TOKENS.SUCCESS}, ${FAKE_TOKENS.THREE_DS} or ${FAKE_TOKENS.DECLINE}`);
    }

    private pending(id: string, nextAction: NextAction): ProviderPaymentResult {
        return { providerPaymentId: id, status: "pending", nextAction };
    }

    async retrievePayment(providerPaymentId: string): Promise<ProviderPaymentState> {
        return { status: fakeStates.get(providerPaymentId) ?? "pending" };
    }

    async confirmPayment(providerPaymentId: string): Promise<ProviderPaymentState> {
        return this.retrievePayment(providerPaymentId);
    }

    async cancelPayment(providerPaymentId: string): Promise<void> {
        fakeStates.set(providerPaymentId, "canceled");
    }

    /** By its id, or by the idempotency key it was started with. */
    async findPayment(lookup: PaymentLookup): Promise<ProviderPaymentLookup> {
        const id = lookup.providerPaymentId ?? paymentsByKey.get(lookup.idempotencyKey)?.providerPaymentId ?? null;
        if (id === null || !fakeStates.has(id)) return { found: false };
        return { found: true, providerPaymentId: id, status: fakeStates.get(id) as PaymentStatus };
    }

    async refund(input: RefundInput): Promise<ProviderRefundResult> {
        if (input.reason === FAKE_REFUND_REASONS.UNREACHABLE) throw unreachable();
        const result: ProviderRefundResult = input.reason === FAKE_REFUND_REASONS.FAIL
            ? { providerRefundId: null, status: "failed", failureReason: "refund_declined" }
            : { providerRefundId: `fake_re_${randomToken(9)}`, status: "succeeded" };
        refundsByKey.set(input.idempotencyKey, result);
        if (input.reason === FAKE_REFUND_REASONS.TIMEOUT) throw lostAnswer();
        return result;
    }

    /** By the idempotency key of the refund ("refund:<id>"). */
    async findRefund(lookup: RefundLookup): Promise<ProviderRefundLookup> {
        const result = refundsByKey.get(lookup.idempotencyKey);
        return result ? { found: true, ...result } : { found: false };
    }

    async parseWebhook(request: WebhookRequest): Promise<ProviderWebhookEvent[]> {
        const problem = timestampedSignatureProblem({
            payload: request.rawBody,
            header: headerValue(request.headers, "fake-signature"),
            secret: String(this.settings.WEBHOOK_SECRET ?? ""),
            toleranceSeconds: 300,
            nowSeconds: Math.floor(this.now() / 1000),
        });
        if (problem !== null) {
            throw new PaymentError("invalid_signature", `The fake webhook was refused: ${problem}`);
        }
        const body = parseJsonBody(request.rawBody, "fake");
        const type = String(body.type ?? "");
        const data = body.data ?? {};
        const base: ProviderWebhookEvent = {
            eventId: String(body.id ?? ""),
            type,
            kind: "ignored",
            providerPaymentId: data.payment_id ? String(data.payment_id) : null,
            reference: data.reference ? String(data.reference) : null,
            amount: Number.isSafeInteger(data.amount) ? data.amount : null,
            currency: typeof data.currency === "string" ? data.currency : null,
            providerSubscriptionId: data.subscription_id ? String(data.subscription_id) : null,
        };
        if (base.eventId === "") {
            throw new PaymentError("invalid_request", "The fake webhook has no id");
        }
        if (EVENT_STATUS[type]) {
            if (base.providerPaymentId) fakeStates.set(base.providerPaymentId, EVENT_STATUS[type]);
            // A "trial_setup" payment (saves the method, charges nothing) may tell the method it saved: payment_method_ref, card_brand, card_last4
            return [{ ...base, kind: "payment", status: EVENT_STATUS[type], failureReason: data.reason ? String(data.reason) : null,
                      paymentMethodRef: data.payment_method_ref ? String(data.payment_method_ref) : null,
                      paymentMethod: data.card_last4 ? { brand: String(data.card_brand ?? "card"), last4: String(data.card_last4) } : null }];
        }
        if (type === "refund.succeeded") {
            return [{ ...base, kind: "refund", refundAmount: Number(data.refund_amount ?? 0), providerRefundId: data.refund_id ? String(data.refund_id) : null }];
        }
        if (type === "subscription.renewed") return [{ ...base, kind: "subscription_renewed", status: "succeeded" }];
        if (type === "subscription.failed") return [{ ...base, kind: "subscription_failed", status: "failed" }];
        if (type === "subscription.canceled") return [{ ...base, kind: "subscription_canceled" }];
        return [base];
    }

    /**
     * A webhook as the fake provider would send it: the body and the headers, signed with [secret]
     * (PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET). For tests and scripts.
     */
    static signedWebhook(secret: string, event: { id: string; type: string; data: Record<string, unknown> },
                         timestamp: number = Math.floor(Date.now() / 1000)): { body: string; headers: Record<string, string> } {
        const body = JSON.stringify(event);
        return { body, headers: { "content-type": "application/json", "fake-signature": signatureHeader(secret, body, timestamp) } };
    }

    /** Tests only: forget the fake payments and refunds of this process. */
    static resetStates(): void {
        fakeStates.clear();
        paymentsByKey.clear();
        refundsByKey.clear();
    }
}
