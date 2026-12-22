import type { Language } from "@TenshiJS/i18n/Languages";
import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { fieldError } from "@TenshiJS/errors/FieldErrors";
import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Subscription } from "@TenshiJS/entity/Subscription";
import { User } from "@TenshiJS/entity/User";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { dateQuery, idParam, pageOf, paginationOf, textQuery } from "@TenshiJS/helpers/RequestParams";
import { limitText } from "@TenshiJS/billing/PlanOptions";
import { defaultPlanCode, getPlan, getPrice, isPriceOnSale, isPurchasable, listPublicPlans, planCatalog, planNameOf, planToResponse, purchasePrice } from "@TenshiJS/billing/Plans";
import { seatUseOf } from "@TenshiJS/billing/OwnerPlan";
import { isSeatQuantity } from "@TenshiJS/billing/SeatPricing";
import { CatalogPlan, CatalogPrice } from "@TenshiJS/billing/PlanCatalog";
import { NextCharge, nextChargeOf, purchaseChargeOf } from "@TenshiJS/billing/NextCharge";
import { addDays } from "@TenshiJS/billing/Periods";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import { BillingOwner, billingOwnerOf, ownerOfOrganization, ownerOfSubscription } from "@TenshiJS/billing/BillingOwner";
import { actorOf } from "@TenshiJS/rbac/RoleGuard";
import { withoutTenant } from "@TenshiJS/tenancy/TenantContext";
import { CANCEL_REASONS, CancelReason } from "@TenshiJS/events/TenshiEvents";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { requestHash, requireIdempotencyKey } from "@TenshiJS/payments/PaymentService";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { coveringAgencyOf } from "@TenshiJS/tenancy/AgencyAccess";
import { agencyNameOf } from "@TenshiJS/credits/CreditPayer";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { SubscriptionPaymentMethod, changeToResponse, currentSubscriptionToResponse, ownerCreditToResponse, purchaseQuoteToResponse, quoteToResponse, redemptionToResponse, subscriptionRowsToResponse } from "@TenshiJS/builtin/billing/dtos/BillingDTO";
import { SubscriptionError, paidPeriodOf } from "@TenshiJS/billing/SubscriptionService";
import { assertPlanFits, badQuantity, planFitOf, seatsToBuy } from "@TenshiJS/billing/PlanFit";
import { BusinessMetricsService, metricsRangeOf } from "@TenshiJS/billing/BusinessMetrics";
import { BillingDetailsService } from "@TenshiJS/billing/BillingDetails";
import { PlanIntentService } from "@TenshiJS/billing/PlanIntent";
import { CreditPack } from "@TenshiJS/entity/CreditPack";
import { PaymentProviderFactory } from "@TenshiJS/payments/PaymentProviderFactory";
import { PAYMENT_PROVIDER_NAMES } from "@TenshiJS/payments/PaymentConfig";
import { paymentServices } from "@TenshiJS/payments";
import { isExpired } from "@TenshiJS/payments/PaymentMethodService";
import { paymentToResponse, subscriptionToResponse } from "@TenshiJS/builtin/payments/dtos/PaymentDTO";
import { PAYMENT_RULES } from "@TenshiJS/builtin/payments/utils/PaymentErrorRules";
import { organizationDomainService } from "@TenshiJS/builtin/organization/services/OrganizationDomain";
import { isModuleActive, isModuleLoaded } from "@TenshiJS/modules/ModuleRegistry";
import { textIn } from "@TenshiJS/i18n/Translations";
import ConfigManager from "@TenshiJS/config/ConfigManager";

/** The longest comment a cancel keeps (what is longer is cut). */
const CANCEL_COMMENT_MAX = 500;

/** B1, multi-tenant: who may buy, change or cancel the plan of the active organization (and redeem coupons for it). */
export const BILLING_PERMISSION = "organization.billing";

/** Whether the logged-in user may manage the billing of what it owns: always in single mode; in multi-tenant mode it needs organization.billing in the active organization. */
export async function mayManageBilling(jwt: JWTObject): Promise<boolean> {
    return !isMultiTenant() || (await getPermissionService().check(jwt.role, BILLING_PERMISSION, typeof jwt.org === "string" ? jwt.org : null)).allowed;
}

/** The seats a request asks for, or null when it says nothing; anything else is a 400 that names the field. */
function askedSeats(value: unknown): number | null {
    if (value === undefined || value === null) return null;
    if (!isSeatQuantity(value)) throw badQuantity();
    return value;
}

/** The same, from the query of the URL (there every value is a text). */
function askedSeatsOfQuery(value: unknown): number | null {
    return askedSeats(value === undefined ? undefined : Number(textQuery(value, 20)));
}

/** What a charge of a plan says at the checkout of the provider, with the name of the plan as the person reads it: "Pro (month)", "Team (month, 5 seats)". */
function chargeText(planName: string, price: CatalogPrice, quantity: number | null): string {
    return `${planName} (${price.interval ?? price.type}${quantity === null ? "" : `, ${quantity} seats`})`;
}

/** The amount to ask for with a key that already made [prior]: startPayment answers that payment and charges nothing. Never 0, which is a free charge. */
function answeredAmount(prior: { amount: number | string }): number {
    return Math.max(1, Number(prior.amount));
}

/** What a purchase is about (BillingController.purchaseOf). */
interface Purchase {
    owner: BillingOwner;
    plan: CatalogPlan;
    price: CatalogPrice;
    /** The seats of a per-seat price, or null */
    quantity: number | null;
}

/*
    Plans, the subscription of the logged-in user, its usage, and the admin routes of the
    subscriptions (see BillingRoutes.ts). The price always comes from plan_prices of the database
    : a client never sends an amount.
*/
export default class BillingController extends ActionController {

    constructor() {
        super(Subscription);
    }

    private get services() {
        return paymentServices();
    }

    /**
     * The card that pays [subscription] for GET /me/subscription: 2.1x, the principal of its owner when it is of the provider of the subscription (with
     * its wallet and whether it expired); else what the last payment told (brand and last 4).
     */
    private async paymentMethodOf(subscription: Subscription): Promise<SubscriptionPaymentMethod | null> {
        if (isModuleLoaded("payments") && subscription.provider) {
            const principal = await this.services.methods.principalOf(ownerOfSubscription(subscription).ownerId);
            if (principal && principal.provider === subscription.provider && (principal.brand || principal.last4)) {
                return { type: principal.type === "wallet" ? "wallet" : "card", brand: principal.brand ?? "", last4: principal.last4 ?? null,
                         wallet: principal.wallet ?? null, expired: isExpired(principal) };
            }
        }
        return this.services.subscriptions.records.paymentMethodSummaryOf(subscription.id);
    }

    /** GET /plans (public): the public plans and the payment providers that are on, with their flows. */
    async plans(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const providers = PAYMENT_PROVIDER_NAMES.flatMap(name => {
                try {
                    const provider = PaymentProviderFactory.forName(name);
                    const capabilities = provider.capabilities();
                    // The next period is charged without the customer when the provider renews by itself or Tenshi charges the saved method
                    return [{ name, flows: capabilities.flows, renews_automatically: capabilities.subscriptions || capabilities.recurringCharges,
                              saves_card_for_trial: capabilities.setupPaymentMethod,
                              // What the front end needs to open the widget of the provider: only values that are public by design (null: none)
                              public_config: provider.publicConfig?.() ?? null }];
                } catch {
                    return [];
                }
            });
            return httpExec.successAction({ plans: await listPublicPlans(this.textLanguage(reqHandler)), default_plan: await defaultPlanCode(),
                                            payment_providers: isModuleActive("payments") ? providers : [] }, ConstHTTPRequest.GET_ALL_SUCCESS);
        } catch (error) {
            return httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
        }
    }

    /**
     * GET /me/subscription -> { plan, subscription, seats, trial_available } (subscription null = on the default plan). The subscription also has
     * scheduled_change (the downgrade that waits for the end of the period, or null) and payment_method ({ brand, last4 } or null);
     * seats (2.1r) says how many people fit and how many there are; trial_available, whether the owner still has its free trial to use;
     * owner_credit (2.1v), the credit of the owner in each currency, which its next purchase or renewal uses (also without a subscription).
     */
    async mySubscription(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            const language = this.textLanguage(reqHandler);
            // 2.1l.2: a workspace the agency pays for says so and shows nothing of the payment of the agency (no subscription, no method)
            const agency = typeof jwt.org === "string" ? await coveringAgencyOf(jwt.org) : null;
            if (agency !== null) {
                const inForce = await this.services.subscriptions.planOf(viewer.userId);
                const covered = await getPlan(inForce.code);
                // 2.1p.2: a complimentary plan of the agency covers its workspaces too (the web says so; nothing of its dates or payment shows)
                const agencyPlan = await this.services.subscriptions.records.currentOf(agency);
                return httpExec.successAction({ plan: covered ? planToResponse(covered, language) : null, subscription: null, seats: await seatUseOf(jwt.org as string, inForce),
                                                // What this workspace paid by itself before is still its own
                                                trial_available: false, owner_credit: ownerCreditToResponse(await this.services.subscriptions.credit.all(billingOwnerOf(viewer.userId))),
                                                complimentary: Boolean(agencyPlan?.complimentary), covered_by_agency: true,
                                                // Who pays, by name, as GET /me/credits says it ("The credits are paid by ...")
                                                agency_name: await agencyNameOf(agency) },
                ConstHTTPRequest.GET_BY_ID_SUCCESS);
            }
            const subscription = await this.services.subscriptions.current(viewer.userId);
            const inForce = await this.services.subscriptions.planOf(viewer.userId);
            const plan = await getPlan(inForce.code);
            const method = subscription ? await this.paymentMethodOf(subscription) : null;
            return httpExec.successAction({ plan: plan ? planToResponse(plan, language) : null,
                                            subscription: subscription ? await currentSubscriptionToResponse(subscription, method, language) : null,
                                            seats: await seatUseOf(billingOwnerOf(viewer.userId).tenantId, inForce),
                                            trial_available: await this.services.subscriptions.trialAvailable(viewer.userId),
                                            owner_credit: ownerCreditToResponse(await this.services.subscriptions.credit.all(billingOwnerOf(viewer.userId))),
                                            complimentary: Boolean(subscription?.complimentary) }, ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /**
     * B1, multi-tenant: the subscription is of the organization, so only its owner (or a role with
     * organization.billing) buys, changes or cancels it; in single mode every user pays its own.
     */
    private async mayPay(jwt: JWTObject): Promise<boolean> {
        // 2.1l.2: the agency pays for its client workspaces ("parent" billing): nothing of the payment is done from inside one
        if (typeof jwt.org === "string" && (await coveringAgencyOf(jwt.org)) !== null) {
            throw new SubscriptionError("covered_by_agency", "The subscription of this workspace is paid by its agency");
        }
        return mayManageBilling(jwt);
    }

    /** The customer data of the payer (never card data). */
    private async customerOf(userId: string) {
        const user: User | null = await new GenericRepository(User).findById(userId, true);
        return { id: userId, email: user?.email ?? null, firstName: user?.first_name ?? null, lastName: user?.last_name ?? null };
    }

    /**
     * POST /me/subscription { plan_code, price_id?, quantity?, trial?, coupon_code?, provider?, flow?, payment_method_token?, manual_method?,
     * return_host? }
     * Header Idempotency-Key required (400 without it; the same key answers the first payment again and with another request 422). A plan with
     * a free trial the user never had starts at once; otherwise a payment of the plan's price starts and the answer has its next_action.
     * [quantity] (2.1r): the seats of a per-seat price; without it, the ones in use.
     * [return_host] (2.1r.2, every route that pays): the custom domain to come back to; one that does not count is ignored, never an error
     * (OrganizationDomainService.returnDomainOf).
     *
     * [renewCurrent] = POST /me/subscription/renew { provider?, flow?, payment_method_token?, manual_method?, coupon_code? } (Idempotency-Key
     * required): pays one more period of the CURRENT subscription before it ends, or while it is late (the web sends no plan nor price: see
     * renewNextPeriod). The period is added from its current end (never from now), so paying early loses nothing. 400 when the provider
     * already renews the subscription by itself.
     */
    async subscribe(reqHandler: RequestHandler, renewCurrent: boolean = false): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await this.mayPay(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            if (renewCurrent) return this.renewNextPeriod(reqHandler, viewer.userId, httpExec);
            const req = reqHandler.getRequest();
            const body = req.body ?? {};
            const planCode = typeof body.plan_code === "string" ? body.plan_code : "";
            const context = eventContextOf(reqHandler.getResponse());
            const key = textQuery(req.header("idempotency-key"), 100);
            const what = await this.purchaseOf(viewer.userId, planCode, Number.isInteger(body.price_id) ? body.price_id : null, body.quantity, key);
            if (typeof what === "string") return httpExec.dynamicError("VALIDATIONS", what);
            const { owner, plan, price, quantity } = what;
            // What the client sent (never what the server derived): it is what the same key is compared with
            const fingerprint = {
                plan_code: planCode, provider: body.provider ?? null, flow: body.flow ?? null,
                payment_method_token: body.payment_method_token ?? null, manual_method: body.manual_method ?? null,
                ...(body.price_id !== undefined ? { price_id: body.price_id } : {}),
                ...(body.quantity !== undefined ? { quantity: body.quantity } : {}),
                ...(body.coupon_code !== undefined ? { coupon_code: body.coupon_code } : {}),
                ...(body.trial !== undefined ? { trial: body.trial } : {}),
            };
            const freeHash = requestHash({ userId: viewer.userId, ...fingerprint });
            // The key of a charge of 0 that already started or renewed the subscription answers it again (before anything is calculated or redeemed)
            if (key && await this.services.subscriptions.answerFreeCharge(`${viewer.userId}:${key}`, freeHash)) return this.freeChargeAgain(httpExec, viewer.userId);

            // trial: true only asks for the free trial. When there is none to give it is never turned into a payment (nothing is charged and
            // no coupon is redeemed); the repeat of the request that already started that trial answers the trial again
            const trialOnly = !renewCurrent && body.trial === true;
            if (trialOnly && !(await this.services.subscriptions.trialPriceFor(viewer.userId, planCode, price.id))) {
                const running = await this.services.subscriptions.current(viewer.userId);
                if (running && running.status === "trialing" && running.plan_code === planCode) {
                    return httpExec.successAction({ subscription: subscriptionToResponse(running), payment: null, next_action: { type: "none" } }, "SUBSCRIPTION_TRIAL_STARTED");
                }
                throw new SubscriptionError("trial_not_available", "The free trial is not available");
            }

            // A coupon of the body is redeemed with the request (the same key never redeems twice)
            if (typeof body.coupon_code === "string" && body.coupon_code.trim() !== "") {
                await this.services.coupons.redeem(owner, body.coupon_code, `${requireIdempotencyKey(key)}:coupon`, requestHash({ code: body.coupon_code.trim().toUpperCase() }), context);
            }

            // What it costs now: the number GET /me/subscription/quote says
            const charge = await this.chargeOfPurchase(what);
            const provider = typeof body.provider === "string" ? body.provider : null;
            const returnDomain = await organizationDomainService().returnDomainOf(body.return_host, owner.tenantId);
            // A provider that renews by itself charges its full price when the trial ends: with a coupon or a credit the customer would pay more than it was
            // told. That trial starts with no payment method (as in the mode "end") and Tenshi asks for the discounted amount before it ends
            if (ConfigManager.getInstance().getConfig().PLANS.TRIAL_PAYMENT_METHOD === "start" && await this.services.subscriptions.trialPriceFor(viewer.userId, planCode, price.id)
                && !(this.services.payments.renewsByItself(provider) && charge.total < charge.amount)) {
                // The trial asks for the payment method first: the checkout saves it without charging, and the trial (and the "trialing"
                // subscription) starts only when it is saved
                const setup = await this.services.payments.startPayment({
                    userId: viewer.userId, customer: await this.customerOf(viewer.userId),
                    amount: 0, currency: price.currency, description: `${textIn(plan, this.textLanguage(reqHandler)).name} (free trial)`,
                    provider, flow: typeof body.flow === "string" ? body.flow : null,
                    purpose: "trial_setup", planCode, priceId: price.id, quantity, organizationId: owner.tenantId,
                    paymentMethodToken: typeof body.payment_method_token === "string" ? body.payment_method_token : null,
                    idempotencyKey: key, context,
                    requestFingerprint: fingerprint, returnDomain,
                });
                const started = await this.services.subscriptions.current(viewer.userId);
                return httpExec.successAction({
                    payment: paymentToResponse(setup.payment, true), next_action: setup.nextAction,
                    subscription: started ? subscriptionToResponse(started) : null,
                }, setup.payment.status === "succeeded" ? "SUBSCRIPTION_TRIAL_STARTED" : "SUBSCRIPTION_STARTED");
            }

            const trial = await this.services.subscriptions.startTrial(viewer.userId, planCode, context, price.id, quantity);
            if (trial) {
                await trial.events.publish();
                return httpExec.successAction({ subscription: subscriptionToResponse(trial.subscription), payment: null, next_action: { type: "none" } },
                    "SUBSCRIPTION_TRIAL_STARTED");
            }
            // The trial was taken in the meantime (another tab): still not a payment
            if (trialOnly) throw new SubscriptionError("trial_not_available", "The free trial is not available");

            const current = await this.services.subscriptions.current(viewer.userId);
            // 2.1p.2: buying while on a complimentary plan (even the same plan) is a new paid subscription that replaces the gift, never its renewal
            const renewing = await this.services.subscriptions.renewsCurrent(current, planCode, price);
            // Another price of the plan on free trial goes on with it while the trial runs, but it is a purchase: its money may come in when the trial is over
            const purpose = renewing && Number(current!.price_id) === price.id ? "renewal" : "subscription";
            // The same key again answers the payment it made, whatever the credit is now (one of 0 too: the card a trial saved never starts a free period)
            const prior = key ? await this.services.payments.payments.findByIdempotencyKey(`${viewer.userId}:${key}`) : null;
            const total = prior ? answeredAmount(prior) : charge.total;
            if (total <= 0) {
                // A coupon of 100 %, or a credit that covers it: nothing to charge (it works as a payment that succeeded)
                const free = await this.services.subscriptions.applyFreeCharge(owner, planCode, price, quantity, purpose, charge.discount,
                    charge.redemptionId, context, null, { key: `${viewer.userId}:${requireIdempotencyKey(key)}`, hash: freeHash, userId: viewer.userId });
                if (free.again) return this.freeChargeAgain(httpExec, viewer.userId);
                await free.events.publish();
                return httpExec.successAction({ subscription: free.subscription ? subscriptionToResponse(free.subscription) : null, payment: null,
                                                next_action: { type: "none" } }, "SUBSCRIPTION_STARTED_FREE");
            }
            const started = await this.services.payments.startPayment({
                userId: viewer.userId, customer: await this.customerOf(viewer.userId),
                amount: total, currency: price.currency, description: chargeText(textIn(plan, this.textLanguage(reqHandler)).name, price, quantity),
                provider, flow: typeof body.flow === "string" ? body.flow : null,
                purpose, planCode, priceId: price.id, quantity,
                organizationId: owner.tenantId, couponRedemptionId: charge.redemptionId, discountAmount: charge.discount,
                subscriptionId: purpose === "renewal" ? current!.id : null,
                paymentMethodToken: typeof body.payment_method_token === "string" ? body.payment_method_token : null,
                manualMethod: typeof body.manual_method === "string" ? body.manual_method : null,
                idempotencyKey: key, context,
                // The retry of the same request is compared with what the client sent, not with what
                // the server derived (the purpose changes once the first payment started the plan)
                requestFingerprint: fingerprint, returnDomain,
            });
            const subscription = await this.services.subscriptions.current(viewer.userId);
            return httpExec.successAction({
                payment: paymentToResponse(started.payment, true), next_action: started.nextAction,
                subscription: subscription ? subscriptionToResponse(subscription) : null,
            }, started.payment.status === "unknown" ? "PAYMENT_BEING_VERIFIED_STARTED" : "SUBSCRIPTION_STARTED");
        });
    }

    /**
     * GET /me/subscription/quote?plan_code=|price_id=&quantity=&coupon_code= (2.1v): what POST /me/subscription would charge now, with no side
     * effect: the same checks (purchaseOf), the same sum (chargeOfPurchase) and the same dates (paidPeriodOf). With a free trial to start, the total
     * is 0 and [trial] says when the first charge comes and how much it is.
     */
    async quotePurchase(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await this.mayPay(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const query = reqHandler.getRequest().query;
            const priceId = query.price_id === undefined ? null : Number(textQuery(query.price_id, 20));
            let planCode = textQuery(query.plan_code, 60) ?? "";
            if (planCode === "" && priceId === null) throw new SubscriptionError("invalid_request", "Send plan_code, price_id or both (GET /plans)").withFields(fieldError("plan_code", "required"));
            if (priceId !== null && (!Number.isInteger(priceId) || priceId <= 0)) throw new SubscriptionError("invalid_request", "price_id must be the id of a price (GET /plans)").withFields(fieldError("price_id", "invalid"));
            if (planCode === "") {
                const only = await getPrice(priceId);
                planCode = (only ? (await planCatalog()).byId.get(only.planId)?.code : null) ?? "";
                if (planCode === "") throw new SubscriptionError("invalid_request", "The price does not exist or is not on sale").withFields(fieldError("price_id", "not_found"));
            }
            const what = await this.purchaseOf(viewer.userId, planCode, priceId, query.quantity === undefined ? undefined : Number(textQuery(query.quantity, 20)), null);
            if (typeof what === "string") return httpExec.dynamicError("VALIDATIONS", what);
            const charge = await this.chargeOfPurchase(what, textQuery(query.coupon_code, 60) || null);
            const { subscriptions } = this.services;
            const current = await subscriptions.current(viewer.userId);
            const renewing = await subscriptions.renewsCurrent(current, planCode, what.price);
            const now = new Date();
            const trial = await subscriptions.trialPriceFor(viewer.userId, planCode, what.price.id);
            const trialEnds = trial ? addDays(now, trial.trialDays) : null;
            return httpExec.successAction(purchaseQuoteToResponse(charge, { renewsCurrent: renewing, trial: trial && trialEnds ? { days: trial.trialDays, ends: trialEnds } : null,
                                                                            period: paidPeriodOf(what.price, renewing ? current : null, trialEnds ?? now) }), "SUBSCRIPTION_QUOTE");
        });
    }

    /**
     * What a purchase is about, checked: the plan and one of its prices ([priceId], or its first one to sell), and the seats it pays. POST
     * /me/subscription and its quote read it here, so both accept and refuse the same. A text: the message of the 400.
     */
    private async purchaseOf(userId: string, planCode: string, priceId: number | null, seats: unknown, key: string | null): Promise<Purchase | "PLAN_UNKNOWN" | "PLAN_NOT_PURCHASABLE"> {
        const plan = await getPlan(planCode);
        if (!plan) return "PLAN_UNKNOWN";
        const price = isPurchasable(plan) ? purchasePrice(plan, priceId) : null;
        if (!price) return "PLAN_NOT_PURCHASABLE";
        const owner = billingOwnerOf(userId);
        // The retry of a purchase that was already made answers it, whatever the owner has now
        const repeated = key !== null && (await this.services.payments.payments.findByIdempotencyKey(`${userId}:${key}`) !== null || await this.services.subscriptions.hasFreeCharge(`${userId}:${key}`));
        if (!repeated) await this.services.subscriptions.assertNotForLife(owner, plan.code);
        const quantity = await this.seatsOfPurchase(userId, plan.code, price, askedSeats(seats), repeated);
        // 2.1p: what the company has active must fit the plan it buys (409 plan_over_limit with data.over); 2.1r: and the seats it buys
        await assertPlanFits(owner.tenantId, planCode, quantity);
        return { owner, plan, price, quantity };
    }

    /** What [purchase] costs its owner now: the one sum of the purchase and of its quote. [code]: a coupon that is not redeemed yet (the quote). */
    private chargeOfPurchase({ owner, ...what }: Purchase, code: string | null = null): Promise<NextCharge> {
        return purchaseChargeOf(owner, what, code, { coupons: this.services.coupons, credit: this.services.subscriptions.credit });
    }

    /**
     * 2.1r: the seats a purchase pays (null: the price is not per seat). Paying one more period of the plan it has keeps its seats: another
     * number is refused, because the seats are changed (and charged for what is left of the period) in POST /me/subscription/seats. The retry
     * of a purchase that already made its payment is never refused: it answers that payment.
     */
    private async seatsOfPurchase(userId: string, planCode: string, price: CatalogPrice, asked: number | null, repeated: boolean): Promise<number | null> {
        const running = await this.services.subscriptions.current(userId);
        const kept = running && running.plan_code === planCode && !running.complimentary && running.quantity !== null ? Number(running.quantity) : null;
        const quantity = await seatsToBuy(billingOwnerOf(userId).tenantId, price, asked, kept);
        if (kept !== null && quantity !== null && quantity !== kept && !repeated) {
            throw new SubscriptionError("invalid_request", `The subscription has ${kept} seats: change them with POST /me/subscription/seats`).withFields(fieldError("quantity", "invalid"));
        }
        return quantity;
    }

    /** The same Idempotency-Key of a charge of 0 again: 200 with the subscription as it is now, and nothing is applied. */
    private async freeChargeAgain(httpExec: HttpAction, userId: string): Promise<any> {
        const current = await this.services.subscriptions.current(userId);
        return httpExec.successAction({ subscription: current ? subscriptionToResponse(current) : null, payment: null, next_action: { type: "none" } }, "SUBSCRIPTION_STARTED_FREE");
    }

    /**
     * POST /me/subscription/renew: pays the NEXT CHARGE of the subscription, the same amount the notice to pay says and the renewal that
     * Tenshi makes by itself charges (nextChargeOf): the price of the next period (the one of the downgrade that waits, when one does),
     * minus the coupon of the owner, minus its credit. The payment carries that price and its plan, and renews THIS subscription (a downgrade
     * to another plan starts at the end of the period that is in course, see SubscriptionService.applySucceededPayment). A total of 0
     * (a coupon of 100 %, or a credit that covers it) pays nothing and renews at once. The same Idempotency-Key answers the first payment
     * again, compared with what the client sent (never with what the server calculated).
     */
    private async renewNextPeriod(reqHandler: RequestHandler, userId: string, httpExec: HttpAction): Promise<any> {
        const running = await this.services.subscriptions.current(userId);
        if (!running) throw new SubscriptionError("not_found", "There is no current subscription to renew");
        if (running.complimentary) throw new SubscriptionError("complimentary", "This plan is complimentary: there is nothing to pay. To pay for a plan, buy one (it replaces the complimentary plan)");
        if (running.provider_subscription_id && !running.cancel_at_period_end) {
            throw new SubscriptionError("invalid_request", "The provider renews this subscription by itself: there is nothing to pay by hand");
        }
        const req = reqHandler.getRequest();
        const body = req.body ?? {};
        const key = requireIdempotencyKey(textQuery(req.header("idempotency-key"), 100));
        const context = eventContextOf(reqHandler.getResponse());
        const owner = billingOwnerOf(userId);
        // What the client sent (never what the server calculated): it is what the same key is compared with
        const fingerprint = {
            renew: true, provider: body.provider ?? null, flow: body.flow ?? null,
            payment_method_token: body.payment_method_token ?? null, manual_method: body.manual_method ?? null,
            ...(body.coupon_code !== undefined ? { coupon_code: body.coupon_code } : {}),
        };
        const freeKey = `${userId}:${key}`;
        const freeHash = requestHash({ userId, ...fingerprint });
        // The key of a charge of 0 that already renewed answers it again (before anything is calculated or redeemed)
        if (await this.services.subscriptions.answerFreeCharge(freeKey, freeHash)) return this.freeChargeAgain(httpExec, userId);
        // A coupon of the body is redeemed with the request (the same key never redeems twice) and lowers this charge
        if (typeof body.coupon_code === "string" && body.coupon_code.trim() !== "") {
            await this.services.coupons.redeem(owner, body.coupon_code, `${key}:coupon`, requestHash({ code: body.coupon_code.trim().toUpperCase() }), context);
        }
        const next = await nextChargeOf(running, this.services.coupons);
        if (!next || next.price.type === "lifetime" || next.amount <= 0) return httpExec.dynamicError("VALIDATIONS", "PLAN_NOT_PURCHASABLE");
        // The same key again answers the payment it made, whatever the balance and the coupon are now
        const prior = await this.services.payments.payments.findByIdempotencyKey(`${userId}:${key}`);
        const total = prior ? answeredAmount(prior) : next.total;
        if (total <= 0) {
            const free = await this.services.subscriptions.applyFreeCharge(owner, next.planCode, next.price, next.quantity, "renewal", next.discount, next.redemptionId, context, running.id,
                { key: freeKey, hash: freeHash, userId });
            if (free.again) return this.freeChargeAgain(httpExec, userId);
            await free.events.publish();
            return httpExec.successAction({ subscription: free.subscription ? subscriptionToResponse(free.subscription) : null, payment: null,
                                            next_action: { type: "none" } }, "SUBSCRIPTION_STARTED_FREE");
        }
        const started = await this.services.payments.startPayment({
            userId, customer: await this.customerOf(userId),
            amount: total, currency: next.currency, description: chargeText(textIn(next.plan, this.textLanguage(reqHandler)).name, next.price, next.quantity),
            provider: typeof body.provider === "string" ? body.provider : null, flow: typeof body.flow === "string" ? body.flow : null,
            purpose: "renewal", planCode: next.planCode, priceId: next.price.id, quantity: next.quantity,
            organizationId: owner.tenantId, couponRedemptionId: next.redemptionId, discountAmount: prior ? Number(prior.discount_amount ?? 0) : next.discount,
            subscriptionId: running.id,
            paymentMethodToken: typeof body.payment_method_token === "string" ? body.payment_method_token : null,
            manualMethod: typeof body.manual_method === "string" ? body.manual_method : null,
            idempotencyKey: key, context,
            requestFingerprint: fingerprint, returnDomain: await organizationDomainService().returnDomainOf(body.return_host, owner.tenantId),
        });
        const subscription = await this.services.subscriptions.current(userId);
        return httpExec.successAction({
            payment: paymentToResponse(started.payment, true), next_action: started.nextAction,
            subscription: subscription ? subscriptionToResponse(subscription) : null,
        }, started.payment.status === "unknown" ? "PAYMENT_BEING_VERIFIED_STARTED" : "SUBSCRIPTION_STARTED");
    }

    /**
     * POST /me/subscription/change { price_id, quantity?, provider?, flow?, payment_method_token?, manual_method? }
     * (B1, Idempotency-Key required). Upgrade: now, with the prorated charge (its payment's
     * next_action) or credit; downgrade: at the end of the period. See tenshi/billing/PlanChangeService.ts.
     *
     * [onlySeats] = POST /me/subscription/seats { quantity, provider?, ... } (2.1r): the same change to the price it has, with another number
     * of seats: more apply now with the prorated charge, fewer wait for the end of the period (409 plan_over_limit when they do not fit).
     */
    async change(reqHandler: RequestHandler, onlySeats: boolean = false): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await this.mayPay(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const req = reqHandler.getRequest();
            const body = req.body ?? {};
            if (!onlySeats && (!Number.isInteger(body.price_id) || body.price_id <= 0)) {
                throw new SubscriptionError("invalid_request", "price_id is required: the id of the new price (GET /plans)")
                    .withFields(fieldError("price_id", body.price_id === undefined ? "required" : "invalid"));
            }
            const quantity = askedSeats(body.quantity);
            if (onlySeats && quantity === null) throw badQuantity(true);
            const key = requireIdempotencyKey(textQuery(req.header("idempotency-key"), 100));
            const context = eventContextOf(reqHandler.getResponse());
            const fingerprint = { ...(onlySeats ? { seats: true } : { price_id: body.price_id }), ...(quantity !== null ? { quantity } : {}),
                                  provider: body.provider ?? null, flow: body.flow ?? null,
                                  payment_method_token: body.payment_method_token ?? null, manual_method: body.manual_method ?? null };
            const returnDomain = await organizationDomainService().returnDomainOf(body.return_host, billingOwnerOf(viewer.userId).tenantId);
            const result = await this.services.changes.change({
                userId: viewer.userId, toPriceId: onlySeats ? null : body.price_id, quantity, idempotencyKey: key, requestHash: requestHash(fingerprint), context, returnDomain,
                // The prorated charge of an upgrade: a payment of purpose "change" (one per change)
                startPayment: async (change, subscription) => {
                    const price = await getPrice(change.to_price_id);
                    // The plan it goes to (the change is not applied yet: the subscription still has the old one)
                    const newPlan = (await planCatalog()).byId.get((price as CatalogPrice).planId);
                    // A provider where Tenshi charges each period with a saved card (Tilopay): the difference is charged with that card, with
                    // the rules of any charge of a saved card (an answer that is not clear leaves it "unknown", never sent twice)
                    const savedCard = subscription.provider && subscription.payment_method_ref && !subscription.provider_subscription_id
                        && this.services.payments.provider(subscription.provider).chargeRecurring !== undefined;
                    const started = await this.services.payments.startPayment({
                        userId: viewer.userId, customer: await this.customerOf(viewer.userId), amount: Number(change.charge),
                        currency: (price as CatalogPrice).currency,
                        description: onlySeats ? `${subscription.plan_code}: from ${change.from_quantity} to ${change.to_quantity} seats` : `Change of plan to ${newPlan ? textIn(newPlan, this.textLanguage(reqHandler)).name : change.to_price_id}`,
                        offSession: Boolean(savedCard),
                        provider: savedCard ? subscription.provider : (typeof body.provider === "string" ? body.provider : null), flow: typeof body.flow === "string" ? body.flow : null,
                        purpose: "change", planCode: newPlan?.code ?? null, priceId: change.to_price_id, quantity: change.to_quantity ?? null,
                        organizationId: subscription.tenant_id ?? null, subscriptionId: subscription.id,
                        paymentMethodToken: savedCard ? subscription.payment_method_ref : (typeof body.payment_method_token === "string" ? body.payment_method_token : null),
                        manualMethod: typeof body.manual_method === "string" ? body.manual_method : null,
                        idempotencyKey: `change:${change.id}`, requestFingerprint: { change: change.id }, context, returnDomain,
                    });
                    await this.services.subscriptions.records.linkChangePayment(change.id, started.payment.id);
                    return { payment: started.payment, nextAction: started.nextAction };
                },
            });
            const subscription = (await this.services.subscriptions.current(viewer.userId)) ?? result.subscription;
            return httpExec.successAction({
                change: changeToResponse(result.change), subscription: subscriptionToResponse(subscription),
                payment: result.payment ? paymentToResponse(result.payment, true) : null, next_action: result.nextAction,
            }, result.change.status === "scheduled" ? "SUBSCRIPTION_CHANGE_SCHEDULED" : result.change.status === "applied" ? "SUBSCRIPTION_CHANGED" : "SUBSCRIPTION_CHANGE_PAYMENT");
        });
    }

    /**
     * GET /me/subscription/change/quote?price_id=&quantity= (B1): what the change would do (up or down, what is charged now, the credit for
     * the days not used, from when it is valid, the dates of the new period) with no side effect. It is the same code as the change.
     * [onlySeats] = GET /me/subscription/seats/quote?quantity= (2.1r): the same answer for a change of seats.
     */
    async quoteChange(reqHandler: RequestHandler, onlySeats: boolean = false): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await this.mayPay(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const quantity = askedSeatsOfQuery(reqHandler.getRequest().query.quantity);
            if (onlySeats) {
                if (quantity === null) throw badQuantity(true);
                return httpExec.successAction(quoteToResponse(await this.services.changes.quote(viewer.userId, null, quantity)), "SUBSCRIPTION_CHANGE_QUOTE");
            }
            const priceId = Number(textQuery(reqHandler.getRequest().query.price_id, 20));
            if (!Number.isInteger(priceId) || priceId <= 0) {
                throw new SubscriptionError("invalid_request", "price_id is required: the id of the new price (GET /plans)")
                    .withFields(fieldError("price_id", reqHandler.getRequest().query.price_id === undefined ? "required" : "invalid"));
            }
            return httpExec.successAction(quoteToResponse(await this.services.changes.quote(viewer.userId, priceId, quantity)), "SUBSCRIPTION_CHANGE_QUOTE");
        });
    }

    /**
     * GET /me/subscription/fit?plan_code= (2.1p): whether what the company has active (its members and pending invitations, its active client
     * workspaces) fits the plan, and what is over. The same check refuses POST /me/subscription and the change of plan. Single mode: it always fits.
     * quantity (2.1r): the seats to buy, when the plan is per seat: they are the limit of members it is measured with.
     */
    async fit(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await this.mayPay(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const planCode = textQuery(reqHandler.getRequest().query.plan_code, 100) ?? "";
            if (planCode === "" || (await getPlan(planCode)) === null) {
                throw new SubscriptionError("invalid_request", "plan_code is required: the code of a plan (GET /plans)")
                    .withFields(fieldError("plan_code", planCode === "" ? "required" : "not_found"));
            }
            const quantity = askedSeatsOfQuery(reqHandler.getRequest().query.quantity);
            return httpExec.successAction(await planFitOf(billingOwnerOf(viewer.userId).tenantId, planCode, quantity), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** POST /me/coupons/redeem { code } (B1, Idempotency-Key required): the next charges of the owner are discounted. */
    async redeemCoupon(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await this.mayPay(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const req = reqHandler.getRequest();
            const code = typeof req.body?.code === "string" ? req.body.code.trim().toUpperCase() : "";
            if (code === "") throw new SubscriptionError("invalid_request", "code is required: the code of the coupon").withFields(fieldError("code", "required"));
            const key = requireIdempotencyKey(textQuery(req.header("idempotency-key"), 100));
            const context = eventContextOf(reqHandler.getResponse());
            const { redemption, coupon } = await this.services.coupons.redeem(billingOwnerOf(viewer.userId), code, key, requestHash({ code }), context);
            // A provider that renews by itself (Stripe, PayPal "automatic") would charge the full price: from now on Tenshi renews, with the discount
            await (await this.services.subscriptions.releaseProviderForDiscount(await this.services.subscriptions.current(viewer.userId), context)).publish();
            return httpExec.successAction(await redemptionToResponse(redemption, coupon), "COUPON_REDEEMED");
        });
    }

    /**
     * GET /me/coupons/quote?code=&price_id=&quantity= (or ?code=&pack_id=): what the coupon would do to the first charge of a price (with
     * its seats, when it is per seat) or a pack of credits, with no side effect (redeemed_count does not change). A coupon that cannot be used answers with data { reason }:
     * not_found 404; not_redeemable, limit_reached and not_applicable 409. Multi-tenant: needs organization.billing.
     */
    async quoteCoupon(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await this.mayPay(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const query = reqHandler.getRequest().query;
            const code = textQuery(query.code, 60) ?? "";
            const priceId = query.price_id === undefined ? null : Number(textQuery(query.price_id, 20));
            const packId = query.pack_id === undefined ? null : Number(textQuery(query.pack_id, 20));
            const problems = [];
            if (code === "") problems.push(fieldError("code", "required"));
            if (priceId === null && packId === null) problems.push(fieldError("price_id", "required"));
            if (priceId !== null && packId !== null) problems.push(fieldError("pack_id", "invalid"));
            if (priceId !== null && (!Number.isInteger(priceId) || priceId <= 0)) problems.push(fieldError("price_id", "invalid"));
            if (packId !== null && (!Number.isInteger(packId) || packId <= 0)) problems.push(fieldError("pack_id", "invalid"));
            if (problems.length > 0) throw new SubscriptionError("invalid_request", "Send code and either price_id or pack_id").withFields(...problems);
            const owner = billingOwnerOf(viewer.userId);
            if (priceId !== null) {
                const price = await getPrice(priceId);
                const plan = price ? (await planCatalog()).byId.get(price.planId) : undefined;
                if (!price || !plan || !isPriceOnSale(price)) {
                    throw new SubscriptionError("invalid_request", "The price does not exist or is not on sale").withFields(fieldError("price_id", "not_found"));
                }
                const quantity = await seatsToBuy(owner.tenantId, price, askedSeatsOfQuery(query.quantity));
                return httpExec.successAction(await this.services.coupons.quote(owner, code, { kind: "price", plan, price, quantity }), "COUPON_QUOTE");
            }
            const pack = isModuleActive("credits") ? await (await Database.getInstance()).getRepository(CreditPack).findOne({ where: { id: packId!, is_deleted: false } }) : null;
            if (!pack || !pack.is_active) {
                throw new SubscriptionError("invalid_request", "The credit pack does not exist or is not on sale").withFields(fieldError("pack_id", "not_found"));
            }
            return httpExec.successAction(await this.services.coupons.quote(owner, code, { kind: "pack", amount: pack.price, currency: pack.currency }), "COUPON_QUOTE");
        });
    }

    /** GET /me/billing_details: the legal name, tax id, address and email of the owner (the organization in multi-tenant mode); all null when none were saved. */
    async getBillingDetails(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await this.mayPay(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            return httpExec.successAction(await new BillingDetailsService().get(billingOwnerOf(viewer.userId)), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /**
     * PUT /me/billing_details { legal_name?, tax_id?, address_line1?, address_line2?, city?, state?, postal_code?, country?, email? }: a partial
     * update (a field that is missing keeps its value; "" or null clears it). country is ISO 3166-1 alpha-2, email an email address. Audited.
     */
    async updateBillingDetails(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await this.mayPay(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const saved = await new BillingDetailsService().update(billingOwnerOf(viewer.userId), reqHandler.getRequest().body, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(saved, "BILLING_DETAILS_UPDATED");
        });
    }

    /**
     * PUT /me/plan_intent { plan_code, price_id?, quantity? }: puts or replaces the plan (and the seats) the person chose before paying (it lasts
     * PLANS.INTENT_TTL_DAYS days). It belongs to the person, so it needs no billing permission and no company. 400 (data.errors) when it is not valid.
     */
    async putPlanIntent(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) =>
            httpExec.successAction(await new PlanIntentService().set(viewer.userId, reqHandler.getRequest().body, this.textLanguage(reqHandler)), "PLAN_INTENT_SAVED"));
    }

    /** DELETE /me/plan_intent: removes the plan the person chose; it does not fail when there was none (data.removed says which). */
    async deletePlanIntent(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) =>
            httpExec.successAction({ removed: await new PlanIntentService().clear(viewer.userId) }, "PLAN_INTENT_CLEARED"));
    }

    /** GET /me/coupons: the coupons the owner redeemed (its organization's in multi-tenant mode). */
    async myCoupons(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const rows = await this.services.coupons.redemptionsOf(billingOwnerOf(viewer.userId).ownerId);
            return httpExec.successAction(await Promise.all(rows.map(row => redemptionToResponse(row.redemption, row.coupon))), ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /**
     * POST /me/subscription/cancel { reason?, comment? }: it ends at the end of the current period. The optional reason (one of CANCEL_REASONS)
     * and comment (text, cut at 500 characters) go into the subscription (cancel_reason, cancel_comment: the business metrics count them), the event
     * subscription.canceled and the audit; a reason that is not on the list is a 400 naming the field. Without a body it works as it always did.
     */
    async cancel(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await this.mayPay(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const body = reqHandler.getRequest().body ?? {};
            const why: { reason?: CancelReason; comment?: string } = {};
            if (body.reason !== undefined && body.reason !== null) {
                if (typeof body.reason !== "string" || !(CANCEL_REASONS as readonly string[]).includes(body.reason)) {
                    throw new SubscriptionError("invalid_request", `reason must be one of: ${CANCEL_REASONS.join(", ")}`).withFields(fieldError("reason", "invalid"));
                }
                why.reason = body.reason as CancelReason;
            }
            if (body.comment !== undefined && body.comment !== null) {
                if (typeof body.comment !== "string") throw new SubscriptionError("invalid_request", "comment must be a text").withFields(fieldError("comment", "invalid"));
                const comment = body.comment.trim().slice(0, CANCEL_COMMENT_MAX).trim();
                if (comment !== "") why.comment = comment;
            }
            const { subscription, events } = await this.services.subscriptions.cancelAtPeriodEnd(viewer.userId, eventContextOf(reqHandler.getResponse()), why);
            await events.publish();
            return httpExec.successAction(subscriptionToResponse(subscription), "SUBSCRIPTION_CANCELED");
        });
    }

    /**
     * POST /me/subscription/change/cancel: undoes the downgrade that waits for the end of the period (GET /me/subscription scheduled_change).
     * The plan and the price stay as they are and the renewal charges the price it is on. No payment is made. 409 no_scheduled_change when
     * none waits. Answers the subscription like GET /me/subscription (scheduled_change null). Multi-tenant: needs organization.billing.
     */
    async cancelScheduledChange(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await this.mayPay(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const { subscription, events } = await this.services.subscriptions.cancelScheduledChange(billingOwnerOf(viewer.userId), eventContextOf(reqHandler.getResponse()));
            await events.publish();
            return httpExec.successAction(await currentSubscriptionToResponse(subscription, await this.paymentMethodOf(subscription),
                this.textLanguage(reqHandler)), "SUBSCRIPTION_CHANGE_CANCELED");
        });
    }

    /**
     * POST /me/subscription/resume (B2): undoes the cancel at the end of the period while the period has not ended. No payment is made:
     * the subscription renews as before. 409 when there is nothing to resume (no current subscription, or its period already ended) and
     * while the organization has a closing scheduled (undo that first). A subscription that is not set to end answers 200 with
     * resumed false, so a retry after a timeout is harmless.
     */
    async resume(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await this.mayPay(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const owner = billingOwnerOf(viewer.userId);
            if (owner.tenantId !== null) {
                const rows = await (await Database.getInstance()).query("SELECT closing_at FROM organizations WHERE id = ? LIMIT 1", [owner.tenantId]);
                if (rows[0]?.closing_at) throw new SubscriptionError("closing_scheduled", "The organization is set to close");
            }
            const result = await this.services.subscriptions.resumeOwner(owner.ownerId, eventContextOf(reqHandler.getResponse()));
            if (!result.resumable || !result.subscription) throw new SubscriptionError("nothing_to_resume", "There is no subscription to resume");
            await result.events.publish();
            return httpExec.successAction({ ...subscriptionToResponse(result.subscription), resumed: result.resumed }, "SUBSCRIPTION_RESUMED");
        });
    }

    /** GET /me/usage -> { plan, seats, metrics: [{ metric, name, period, limit, used, remaining, resets_at }] } */
    async usage(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const { plan, metrics } = await this.services.quotas.usageOf(viewer.userId);
            const language = this.textLanguage(reqHandler);
            const seats = await seatUseOf(billingOwnerOf(viewer.userId).tenantId, await this.services.subscriptions.planOf(viewer.userId));
            return httpExec.successAction({ plan, seats, metrics: metrics.map(metric => ({
                metric: metric.metric, name: limitText(metric.metric, language)?.name ?? null, period: metric.period, limit: metric.limit, used: metric.used, remaining: metric.remaining,
                resets_at: metric.resetsAt ? metric.resetsAt.toISOString() : null,
            })) }, ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /**
     * Multi-tenant: the admin routes of the subscriptions are of the PLATFORM (gifting or extending a plan is never a power of a company).
     * They pass the super admin and whoever acts OUTSIDE every company (no active company in the token) with a platform role that holds the
     * permission (the check of the module already passed); both reach every company. Whoever acts INSIDE a company with a company role
     * (its admin, a copy of a role, anyone) is refused, even if an old database still holds the grant. Single mode: always passes.
     */
    private async mayManagePlatform(jwt: JWTObject): Promise<boolean> {
        if (!isMultiTenant()) return true;
        return (await actorOf(jwt)).isSuperAdmin || typeof jwt.org !== "string" || jwt.org === "";
    }

    /** Whether the admin routes reach every company: multi-tenant mode (the caller already passed mayManagePlatform). */
    private async reachesEveryCompany(_jwt: JWTObject): Promise<boolean> {
        return isMultiTenant();
    }

    /** [work] reaching the rows of every company (the super admin's bypass of the tenant filter, written to the security audit). */
    private everyCompany<T>(work: () => Promise<T>): Promise<T> {
        return withoutTenant("platform console: subscriptions of any company", work);
    }

    /** The admin rows of [subscriptions]: each with its company, its owner and the name of its plan (grouped queries for the whole page). */
    private async rowsOf(subscriptions: Subscription[], language: Language): Promise<Record<string, unknown>[]> {
        return subscriptionRowsToResponse(subscriptions, await this.services.subscriptions.records.contextOf(subscriptions), language);
    }

    /**
     * GET /subscriptions?user_id=&status=&plan_code=&organization_id=&q=&page=&size= (admin, module SUBSCRIPTION). Multi-tenant: the platform
     * super admin (or a platform role acting outside every company) lists the subscriptions of every company (organization_id narrows to one;
     * q searches the name of the company and the name and email of its owner); anyone acting inside a company is a 403. Each row has organization_id, organization_name
     * (null in single mode), owner and plan_name.
     */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ jwt, httpExec }) => {
            if (!(await this.mayManagePlatform(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const query = reqHandler.getRequest().query;
            const { page, size } = pageOf(reqHandler.getRequest());
            const filters = {
                userId: textQuery(query.user_id, 100), status: textQuery(query.status, 20), planCode: textQuery(query.plan_code, 50),
                organizationId: textQuery(query.organization_id, 100), q: textQuery(query.q, 200),
            };
            const read = async () => {
                const { rows, total } = await this.services.subscriptions.list(filters, page, size);
                return { rows: await this.rowsOf(rows, this.textLanguage(reqHandler)), total };
            };
            const { rows, total } = (await this.reachesEveryCompany(jwt)) ? await this.everyCompany(read) : await read();
            return httpExec.successAction(rows, ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /**
     * GET /subscriptions/metrics?from=&to=&mrr_past_due= (the platform, permission subscription.metrics_read): the business metrics (MRR, ARR,
     * counts by state and by plan, new subscriptions, trials, churn by reason, revenue and a series of 12 months). Without from and to: the last
     * 30 days. Multi-tenant: only the platform (the super admin, or a platform role outside every company); anyone acting inside a company is a 403.
     * Every definition is in "Business metrics" of docs/en/modules/billing.md (see BusinessMetrics.ts).
     */
    async metrics(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            if (!(await this.mayManagePlatform(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const query = reqHandler.getRequest().query;
            const range = metricsRangeOf(textQuery(query.from, 40), textQuery(query.to, 40));
            if ("invalid" in range) throw new SubscriptionError("invalid_request", range.why).withFields(fieldError(range.invalid, "invalid"));
            const pastDue = textQuery(query.mrr_past_due, 10) ?? "include";
            if (pastDue !== "include" && pastDue !== "exclude") {
                throw new SubscriptionError("invalid_request", "mrr_past_due must be include or exclude").withFields(fieldError("mrr_past_due", "invalid"));
            }
            const read = () => this.metricsService.compute(range, pastDue);
            const metrics = await (isMultiTenant() ? this.everyCompany(read) : read());
            // The names of the plans in the language of who reads (the numbers are kept for a while, the names are not)
            const language = this.textLanguage(reqHandler);
            const plans = await Promise.all(metrics.plans.map(async row => ({ ...row, plan_name: (await planNameOf(row.plan_code, language)) ?? row.plan_name })));
            return httpExec.successAction({ ...metrics, plans }, ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    private readonly metricsService = new BusinessMetricsService();

    /**
     * POST /subscriptions (admin): assigns a plan without a payment.
     * Single mode { user_id, plan_code, current_period_end? }. Multi-tenant { organization_id, plan_code, current_period_end? }: the plan goes to THAT
     * company (its owner is recorded as the payer), never to the active company of the caller; without organization_id it is a 400. Only the
     * platform (see mayManagePlatform) may call it, and it may name any company; anyone acting inside a company is a 403. 404 when the company
     * does not exist, 409 organization_closed when it is closed.
     */
    async assign(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ jwt, httpExec }) => {
            if (!(await this.mayManagePlatform(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const body = reqHandler.getRequest().body ?? {};
            const end = dateQuery(body.current_period_end);
            const context = eventContextOf(reqHandler.getResponse());
            // 2.1p.2: the plan is complimentary: forever (no end), until current_period_end (a future date), or one period; never both
            const endErrors = [
                ...(end === "invalid" ? [fieldError("current_period_end", "invalid")] : []),
                ...(end instanceof Date && end.getTime() <= Date.now() ? [fieldError("current_period_end", "out_of_range")] : []),
                ...(body.forever !== undefined && body.forever !== null && typeof body.forever !== "boolean" ? [fieldError("forever", "invalid")] : []),
                ...(body.forever === true && end !== null ? [fieldError("forever", "invalid", { conflicts_with: "current_period_end" })] : []),
            ];
            const forever = body.forever === true;
            // 2.1r: the seats given with the plan (without them, the limit of the plan applies)
            const quantity = askedSeats(body.quantity);
            const validEnd = end instanceof Date ? end : null;
            if (isMultiTenant()) {
                if (typeof body.organization_id !== "string" || body.organization_id.trim() === "" || endErrors.length > 0) {
                    throw new SubscriptionError("invalid_request", "Send organization_id (the company that gets the plan), plan_code and optionally current_period_end (a future ISO 8601 date) or forever: true (not both)")
                        .withFields(...(typeof body.organization_id !== "string" || body.organization_id.trim() === "" ? [fieldError("organization_id", body.organization_id === undefined ? "required" : "invalid")] : []),
                                    ...endErrors);
                }
                const organizationId = body.organization_id.trim();
                const active = typeof jwt.org === "string" && jwt.org !== "" ? jwt.org : null;
                const everyCompany = await this.reachesEveryCompany(jwt);
                const records = this.services.subscriptions.records;
                const company = everyCompany || organizationId === active ? await records.organizationOf(organizationId) : null;
                if (!company) throw new SubscriptionError("not_found", "The organization does not exist");
                if (company.status === "closed") throw new SubscriptionError("organization_closed", "The organization is closed");
                const payer = await records.payerOfOrganization(organizationId);
                if (!payer) throw new SubscriptionError("invalid_request", "The organization has no owner to record as the payer");
                const via = organizationId !== active ? "platform" : undefined;
                const assignTo = () => this.services.subscriptions.assign(payer, String(body.plan_code ?? ""), validEnd, context, { owner: ownerOfOrganization(organizationId, payer), via, forever, quantity });
                const { subscription, events } = everyCompany ? await this.everyCompany(assignTo) : await assignTo();
                await events.publish();
                return httpExec.successAction((await this.rowsOf([subscription], this.textLanguage(reqHandler)))[0], ConstHTTPRequest.INSERT_SUCCESS);
            }
            if (typeof body.user_id !== "string" || body.user_id === "" || endErrors.length > 0) {
                throw new SubscriptionError("invalid_request", "Send user_id, plan_code and optionally current_period_end (a future ISO 8601 date) or forever: true (not both)")
                    .withFields(...(typeof body.user_id !== "string" || body.user_id === "" ? [fieldError("user_id", body.user_id === undefined ? "required" : "invalid")] : []), ...endErrors);
            }
            if (!(await new GenericRepository(User).findById(body.user_id, true))) {
                throw new SubscriptionError("invalid_request", "The user does not exist");
            }
            const { subscription, events } = await this.services.subscriptions.assign(body.user_id, String(body.plan_code ?? ""), validEnd, context, { forever, quantity });
            await events.publish();
            return httpExec.successAction((await this.rowsOf([subscription], this.textLanguage(reqHandler)))[0], ConstHTTPRequest.INSERT_SUCCESS);
        });
    }

    /**
     * PUT /subscriptions/:id { plan_code?, current_period_end?, cancel_at_period_end?, status? ("canceled" | "expired": ends now) } (admin).
     * Multi-tenant: the platform (super admin or a platform role outside every company) changes the subscription of any company (audited with
     * via "platform" when it is not its active one); anyone acting inside a company is a 403.
     */
    async update(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ jwt, httpExec }) => {
            if (!(await this.mayManagePlatform(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const context = eventContextOf(reqHandler.getResponse());
            const body = reqHandler.getRequest().body ?? {};
            const update = async (via: "platform" | null) => this.services.subscriptions.adminUpdate(id, body, context, via);
            let result;
            if (await this.reachesEveryCompany(jwt)) {
                const active = typeof jwt.org === "string" && jwt.org !== "" ? jwt.org : null;
                result = await this.everyCompany(async () => {
                    const found = await this.services.subscriptions.find(id);
                    return update(found?.tenant_id && found.tenant_id !== active ? "platform" : null);
                });
            } else {
                result = await update(null);
            }
            await result.events.publish();
            return httpExec.successAction((await this.rowsOf([result.subscription], this.textLanguage(reqHandler)))[0], "SUBSCRIPTION_UPDATED");
        });
    }

    /** POST /examples/quota/export: a sample route that spends 1 of the quota exports_per_month (see BillingRoutes). */
    async quotaExample(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) =>
            httpExec.successAction({ done: true, quota: reqHandler.getResponse().locals.quota ?? null }, ConstHTTPRequest.INSERT_SUCCESS));
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, PAYMENT_RULES);
    }
}
