import { PaymentProviderConfig } from "tenshi/config/ConfigManager";
import { PaymentError } from "tenshi/payments/PaymentErrors";
import { formatAmount } from "tenshi/payments/Money";
import { IPaymentProvider, PaymentProviderOptions } from "tenshi/payments/providers/IPaymentProvider";
import {
    CreatePaymentInput, PaymentCapabilities, PaymentLookup, ProviderPaymentLookup, ProviderPaymentResult, ProviderPaymentState,
    ProviderRefundLookup, ProviderRefundResult, ProviderWebhookEvent, RefundInput, RefundLookup,
} from "tenshi/payments/PaymentTypes";

/*
    Manual payments: SINPE Movil, a bank transfer, or any method an admin checks by hand.

      1. Starting the payment answers "manual_instructions": the method, our reference, the amount and
         the texts of PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD> (phone, account, IBAN, instructions...).
      2. The customer pays outside the app (writing the reference) and uploads the receipt
         (POST /me/payments/:id/proof, kept in the FileStorage).
      3. An admin approves it (POST /payments/:id/approve: the payment succeeds and the plan starts)
         or rejects it (POST /payments/:id/reject: the payment fails).

    There is nobody to call and no webhook: the state is decided by the admin in PaymentService. A
    refund is also done by hand (the admin sends the money back) and only recorded here.
*/

export class ManualProvider implements IPaymentProvider {
    readonly name = "manual";

    constructor(private readonly settings: PaymentProviderConfig, _options: PaymentProviderOptions) {}

    capabilities(): PaymentCapabilities {
        return { flows: ["manual"], refunds: true, partialRefunds: true, subscriptions: false, recurringCharges: false, setupPaymentMethod: false, webhooks: "none" };
    }

    /** The methods that are on (SINPE_MOVIL, BANK_TRANSFER...), in the order of the configuration. */
    enabledMethods(): string[] {
        const methods = this.settings.METHODS && typeof this.settings.METHODS === "object" ? this.settings.METHODS : {};
        return Object.entries(methods).filter(([, method]: [string, any]) => method?.ENABLED === true).map(([name]) => name.toUpperCase());
    }

    async createPayment(input: CreatePaymentInput): Promise<ProviderPaymentResult> {
        const methods = this.enabledMethods();
        const method = input.manualMethod ? String(input.manualMethod).toUpperCase() : methods[0];
        if (!method || !methods.includes(method)) {
            throw new PaymentError("invalid_request",
                `Unknown or disabled manual method: use one of ${methods.join(", ") || "(none: turn one on in PAYMENTS.PROVIDERS.MANUAL.METHODS)"}`);
        }
        // Every text of the method except ENABLED is shown to the customer (labels, phone, account...)
        const instructions: Record<string, string> = {};
        for (const [key, value] of Object.entries(this.settings.METHODS[method] ?? this.settings.METHODS[method.toLowerCase()] ?? {})) {
            if (key !== "ENABLED" && (typeof value === "string" || typeof value === "number")) {
                instructions[key.toLowerCase()] = String(value);
            }
        }
        return {
            providerPaymentId: null,
            status: "pending",
            nextAction: {
                type: "manual_instructions", method, reference: input.reference, amount: input.amount, currency: input.currency,
                amount_display: formatAmount(input.amount, input.currency), instructions, upload_url: `/me/payments/${input.paymentId}/proof`,
            },
        };
    }

    /** Nobody to ask: an admin decides (approve / reject). */
    async retrievePayment(): Promise<ProviderPaymentState> {
        return { status: "pending" };
    }

    async confirmPayment(): Promise<ProviderPaymentState> {
        return { status: "pending" };
    }

    async cancelPayment(): Promise<void> {
        // Nothing to tell anybody
    }

    /** The admin returned the money by hand: it is only recorded. */
    async refund(_input: RefundInput): Promise<ProviderRefundResult> {
        return { providerRefundId: null, status: "succeeded" };
    }

    /** Never unknown (nobody is called): an admin decides it. */
    async findPayment(lookup: PaymentLookup): Promise<ProviderPaymentLookup> {
        return { found: true, providerPaymentId: lookup.providerPaymentId, status: "pending" };
    }

    /** A manual refund is only recorded: it is done. */
    async findRefund(lookup: RefundLookup): Promise<ProviderRefundLookup> {
        return { found: true, providerRefundId: lookup.providerRefundId, status: "succeeded" };
    }

    async parseWebhook(): Promise<ProviderWebhookEvent[]> {
        throw new PaymentError("unknown_provider", "Manual payments have no webhooks: an admin approves them (POST /payments/:id/approve)");
    }
}
