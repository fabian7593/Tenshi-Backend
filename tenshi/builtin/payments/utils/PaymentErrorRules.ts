import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleAnswer, RuleTable, dataOf } from "@TenshiJS/errors/answerRuleError";
import { PaymentError } from "@TenshiJS/payments/PaymentErrors";
import { SubscriptionError } from "@TenshiJS/billing/SubscriptionService";
import { PlanOverLimitError } from "@TenshiJS/billing/PlanFit";
import { CouponError } from "@TenshiJS/billing/CouponService";
import { BillingDetailsError } from "@TenshiJS/billing/BillingDetails";
import { PlanIntentError } from "@TenshiJS/billing/PlanIntent";
import { PaymentMethodError } from "@TenshiJS/payments/PaymentMethodService";

/*
    The statuses of the errors of payments or subscriptions, the same for every route:

      disabled / unknown_provider / not_found     404  (the message says which key turns it on)
      invalid_request / flow_not_supported /
      invalid_amount / invalid_signature          400
      invalid_transition / refund_not_supported   409
      idempotency_key_required                    400  (the header Idempotency-Key is missing)
      idempotency_key_reused                      422  (the same key with another request)
      coupons: not_found 404, the others 409 (not_redeemable, limit_reached, not_applicable), all with data { reason }
      covered_by_agency 409 with data { reason } (a client workspace whose agency pays: it has nothing to buy)
      trial_not_available 409 with data { reason } (POST /me/subscription with trial: true and no trial to give: nothing is charged)
      lifetime_plan 409 with data { reason } (POST /me/subscription and its quote: the owner already has that plan for life)
      next_period_paid 409 with data { reason: "next_period_paid" } (the next period is already paid with the new plan: undoing the downgrade, or a change of plan now that cannot be priced exactly)
      plan_over_limit 409 with data { reason: "plan_over_limit", over: [{ metric, limit, used, members?, invitations? }] } (what is active does not fit the plan: adjust first)
      complimentary 409 with data { reason: "complimentary" } (2.1p.2: renew or change a plan the platform gave: buy a plan instead, it replaces the gift)
      paid_subscription 409 with data { reason: "paid_subscription", errors } (2.1r: PUT /subscriptions/:id with the plan or the seats of a paid one: its owner changes them, and they are charged)
      payment_being_verified 409 with data { reason: "payment_being_verified" } (a payment of the user is "unknown": do not pay again)
      2.1x, the saved payment methods: not_found 404; 409 with data { reason } for principal_in_use (choose another principal first),
      last_method_in_use (add another or cancel the renewal), is_principal (the principal cannot be the backup), pending (still being added
      at the provider: confirm again) and setup_failed (the provider did not save it: add it again); a wrong field 400
      not_configured                              503  (which key is missing goes only to the log), data { reason: "provider_not_configured" }
      provider_error / provider_unavailable       502  (the details of the provider only to the log). data.reason says whether something may have
                                                       been charged: provider_refused (no: it said no) or provider_unavailable (it is not known)
      anything else                               500  (a general error, with a reference)

    The messages of PaymentError and SubscriptionError are written for the client: they say what to
    do and never carry keys, tokens or the provider's answer.
*/
const KEY_REUSED = { status: ConstStatusJson.UNPROCESSABLE_ENTITY, key: ConstMessagesJson.IDEMPOTENCY_KEY_REUSED };

/** A coupon refusal: the status, and data { reason } with the code (not_found, not_redeemable, limit_reached, not_applicable) for the client to switch on. */
const couponRefusal = (status: string): RuleAnswer => (error, httpExec) =>
    httpExec.dynamicErrorMessageDirectly(status, (error as CouponError).message, { reason: (error as CouponError).code });

export const PAYMENT_RULES: RuleTable[] = [
    {
        errorClass: SubscriptionError,
        codes: {
            not_found: { status: ConstStatusJson.NOT_FOUND, key: "SUBSCRIPTION_NOT_FOUND" },
            already_canceled: { status: ConstStatusJson.CONFLICT, key: "SUBSCRIPTION_ALREADY_CANCELED" },
            nothing_to_resume: { status: ConstStatusJson.CONFLICT, key: "SUBSCRIPTION_NOTHING_TO_RESUME", reason: "nothing_to_resume" },
            closing_scheduled: { status: ConstStatusJson.CONFLICT, key: "SUBSCRIPTION_RESUME_CLOSING", reason: "closing_scheduled" },
            no_scheduled_change: { status: ConstStatusJson.CONFLICT, key: "SUBSCRIPTION_NO_SCHEDULED_CHANGE", reason: "no_scheduled_change" },
            organization_closed: { status: ConstStatusJson.CONFLICT, key: ConstMessagesJson.ORGANIZATION_IS_CLOSED, reason: "organization_closed" },
            // 2.1l.2: a client workspace covered by the subscription of its agency does not buy, change or cancel anything itself
            covered_by_agency: { status: ConstStatusJson.CONFLICT, key: "SUBSCRIPTION_COVERED_BY_AGENCY", reason: "covered_by_agency" },
            trial_not_available: { status: ConstStatusJson.CONFLICT, key: "SUBSCRIPTION_TRIAL_NOT_AVAILABLE", reason: "trial_not_available" },
            // 2.1v.2: the owner already has that plan for life: there is nothing to buy, and another way to pay it would make it end
            lifetime_plan: { status: ConstStatusJson.CONFLICT, key: "SUBSCRIPTION_LIFETIME_PLAN", reason: "lifetime_plan" },
            // The message of the error says what is blocked (the change of plan, or undoing the downgrade): both are the same refusal
            next_period_paid: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.CONFLICT, (error as SubscriptionError).message, { reason: "next_period_paid" }),
            // 2.1p: what the company has active does not fit the plan: the message says what is over, data.over the numbers of each metric
            plan_over_limit: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.CONFLICT, (error as SubscriptionError).message,
                { reason: "plan_over_limit", over: error instanceof PlanOverLimitError ? error.fit.over : [] }),
            // 2.1p.2: a complimentary plan has nothing to renew nor to change with proration: the owner buys a plan (it replaces the gift)
            complimentary: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.CONFLICT, (error as SubscriptionError).message, { reason: "complimentary" }),
            // 2.1r: the platform does not change the plan nor the seats of a paid subscription by hand; the message names the route that does
            paid_subscription: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.CONFLICT, (error as SubscriptionError).message, dataOf(error, { reason: "paid_subscription" }) as object),
            idempotency_key_reused: KEY_REUSED,
        },
        otherwise: ConstStatusJson.VALIDATIONS,
    },
    { errorClass: BillingDetailsError, codes: {}, otherwise: ConstStatusJson.VALIDATIONS },
    {
        errorClass: PaymentMethodError,
        codes: {
            not_found: { status: ConstStatusJson.NOT_FOUND, key: "PAYMENT_METHOD_NOT_FOUND" },
            principal_in_use: { status: ConstStatusJson.CONFLICT, key: "PAYMENT_METHOD_PRINCIPAL_IN_USE", reason: "principal_in_use" },
            last_method_in_use: { status: ConstStatusJson.CONFLICT, key: "PAYMENT_METHOD_LAST_IN_USE", reason: "last_method_in_use" },
            is_principal: { status: ConstStatusJson.CONFLICT, key: "PAYMENT_METHOD_IS_PRINCIPAL", reason: "is_principal" },
            pending: { status: ConstStatusJson.CONFLICT, key: "PAYMENT_METHOD_PENDING", reason: "pending" },
            // The message says what the provider answered (a code of the provider, never a card number)
            setup_failed: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.CONFLICT, (error as PaymentMethodError).message, { reason: "setup_failed" }),
        },
        otherwise: ConstStatusJson.VALIDATIONS,
    },
    { errorClass: PlanIntentError, codes: {}, otherwise: ConstStatusJson.VALIDATIONS },
    {
        errorClass: CouponError,
        codes: { not_found: couponRefusal(ConstStatusJson.NOT_FOUND), idempotency_key_reused: KEY_REUSED },
        otherwise: couponRefusal(ConstStatusJson.CONFLICT),
    },
    {
        errorClass: PaymentError,
        codes: {
            disabled: ConstStatusJson.NOT_FOUND,
            unknown_provider: ConstStatusJson.NOT_FOUND,
            not_found: ConstStatusJson.NOT_FOUND,
            invalid_transition: ConstStatusJson.CONFLICT,
            refund_not_supported: ConstStatusJson.CONFLICT,
            not_configured: { status: ConstStatusJson.SERVICE_UNAVAILABLE, key: "PAYMENT_PROVIDER_NOT_CONFIGURED", reason: "provider_not_configured", log: true },
            provider_error: { status: ConstStatusJson.BAD_GATEWAY, key: "PAYMENT_PROVIDER_ERROR", reason: "provider_refused", log: true },
            provider_unavailable: { status: ConstStatusJson.BAD_GATEWAY, key: "PAYMENT_PROVIDER_ERROR", reason: "provider_unavailable", log: true },
            payment_being_verified: { status: ConstStatusJson.CONFLICT, key: "PAYMENT_BEING_VERIFIED", reason: "payment_being_verified" },
            idempotency_key_required: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.IDEMPOTENCY_KEY_REQUIRED },
            idempotency_key_reused: KEY_REUSED,
            invalid_signature: { status: ConstStatusJson.VALIDATIONS, key: "PAYMENT_INVALID_SIGNATURE", log: true },
        },
        otherwise: ConstStatusJson.VALIDATIONS,
    },
];