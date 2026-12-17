import { RequestHandler } from "@TenshiJS/modules/index";
import JWTObject from "@TenshiJS/objects/JWTObject";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import { ConstHTTPRequest, ConstMessagesJson } from "@TenshiJS/consts/Const";
import { CreditPack } from "@TenshiJS/entity/CreditPack";
import { CreditLedgerEntry, CreditWallet } from "@TenshiJS/entity/CreditRecords";
import { User } from "@TenshiJS/entity/User";
import { eventBus } from "@TenshiJS/events/EventBus";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { idParam, listQueryOf, pageOf, paginationOf, textQuery } from "@TenshiJS/helpers/RequestParams";
import { CREDIT_LEDGER_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { creditService } from "@TenshiJS/credits/CreditService";
import { CreditOwner, creditOwnerOf } from "@TenshiJS/credits/CreditOwner";
import { CreditError } from "@TenshiJS/credits/CreditErrors";
import { CREDIT_PACK_PURPOSE } from "@TenshiJS/credits/CreditPurchases";
import { creditActionPrices, isDeclaredCreditAction } from "@TenshiJS/credits/CreditActions";
import type { Language } from "@TenshiJS/i18n/Languages";
import { textIn } from "@TenshiJS/i18n/Translations";
import { paymentServices } from "@TenshiJS/payments";
import { billingOwnerOf } from "@TenshiJS/billing/BillingOwner";
import { CouponDiscount } from "@TenshiJS/billing/CouponService";
import { isModuleActive, isModuleLoaded } from "@TenshiJS/modules/ModuleRegistry";
import { requireIdempotencyKey } from "@TenshiJS/payments/PaymentService";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { BILLING_PERMISSION, mayManageBilling } from "@TenshiJS/builtin/billing/controllers/BillingController";
import { organizationDomainService } from "@TenshiJS/builtin/organization/services/OrganizationDomain";
import { paymentToResponse } from "@TenshiJS/builtin/payments/dtos/PaymentDTO";
import { packQuoteToResponse, packToResponse } from "@TenshiJS/builtin/credits/dtos/CreditPackDTO";
import { autoPayToResponse, balanceToResponse, entryToResponse, paymentIdOfEntry, purchasePaymentToResponse } from "@TenshiJS/builtin/credits/dtos/CreditDTO";
import { autoPayService } from "@TenshiJS/credits/AutoPay";
import { actorOf } from "@TenshiJS/rbac/RoleGuard";
import { CreditCapAdminService, parseCapBody } from "@TenshiJS/builtin/credits/services/CreditCapAdminService";
import { CreditPackAdminService } from "@TenshiJS/builtin/credits/services/CreditPackAdminService";
import { parseAdjustBody, parseAutoPayBody, walletOwnerOf } from "@TenshiJS/builtin/credits/validations/CreditValidations";
import { CREDIT_RULES } from "@TenshiJS/builtin/credits/utils/CreditErrorRules";

/** A text of the body, or null. */
function textOf(value: unknown): string | null {
    return typeof value === "string" ? value : null;
}

/*
    The AI credits of the logged-in user (or of its active organization in multi-tenant mode), the
    purchase of a pack, and the admin routes of a wallet (see CreditRoutes.ts). The ledger is only
    read here: a correction is a new row "adjust" (POST .../adjust), never an edit.
*/
export default class CreditController extends ActionController {

    constructor(private readonly packs: CreditPackAdminService = new CreditPackAdminService()) {
        super(CreditWallet);
    }

    /** The owner of the request: the user, or the active organization (403 TENANT_REQUIRED without one). */
    private ownerOf(userId: string): CreditOwner {
        return creditOwnerOf(userId) as CreditOwner;
    }

    /**
     * A page of the ledger of [owner] with its pagination block ([names]: see entryToResponse). 2.1x: a purchase row carries its payment, all of
     * the page read in one query; [receipts]: the viewer may read the receipts (else receipt_id is null).
     */
    private async historyOf(reqHandler: RequestHandler, owner: CreditOwner, names: ReadonlyMap<string, string> | null = null, receipts: boolean = true) {
        const { page, size } = pageOf(reqHandler.getRequest());
        const { rows, total } = await creditService().history(owner, page, size, listQueryOf(reqHandler.getRequest(), CREDIT_LEDGER_LIST));
        const ids = rows.map(row => paymentIdOfEntry(row)).filter((id): id is number => id !== null);
        const paid = ids.length > 0 && isModuleLoaded("payments") ? await paymentServices().payments.payments.withReceiptIds(ids) : new Map();
        const paymentOf = (row: CreditLedgerEntry) => {
            const found = paid.get(paymentIdOfEntry(row) ?? 0);
            return found ? purchasePaymentToResponse(found.payment, receipts ? found.receiptId : null) : null;
        };
        return { rows: rows.map(row => entryToResponse(row, names, paymentOf(row))), pagination: paginationOf(total, page, size) };
    }

    /** code -> name of the actions that have a name of their own in [language]. */
    private async actionNamesIn(language: Language): Promise<Map<string, string>> {
        const rows = (await creditActionPrices().all()).filter(row => row.translations[language]?.name !== undefined);
        return new Map(rows.map(row => [row.code, textIn(row, language).name]));
    }

    /** GET /me/credits -> { owner, balance, reserved, available, total, expiring_soon } */
    async myCredits(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const owner = this.ownerOf(viewer.userId);
            return httpExec.successAction(balanceToResponse(owner, await creditService().balanceOf(owner)), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** GET /me/credits/history?page=&size= (newest first; the actions named in the language of the request) */
    async myHistory(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, jwt, httpExec }) =>
            httpExec.successAction(await this.historyOf(reqHandler, this.ownerOf(viewer.userId), await this.actionNamesIn(this.textLanguage(reqHandler)),
                await mayManageBilling(jwt)), ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** GET /me/credits/packs: the packs on sale, in the language of the request */
    async packsOnSale(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const language = this.textLanguage(reqHandler);
            return httpExec.successAction((await this.packs.list(true)).map(pack => packToResponse(pack, language)), ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /** 2.1p.2: GET /me/credits/prices: the active actions the code charges, with their price, in the language of the request. */
    async actionPrices(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const language = this.textLanguage(reqHandler);
            const rows = (await creditActionPrices().all()).filter(row => row.active && isDeclaredCreditAction(row.code));
            return httpExec.successAction(rows.map(row => ({ code: row.code, ...textIn(row, language), credits: row.credits })), ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /** 2.1p.2: POST /examples/credits/product-description: the sample of spendCredits("product_description") (the charge is reserved before this runs). */
    async actionExample(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const spend = reqHandler.getResponse().locals.creditSpend as { action: string; credits: number } | undefined;
            return httpExec.successAction({ done: true, action: reqHandler.getCreditAction(), credits: spend?.credits ?? 0 }, ConstHTTPRequest.INSERT_SUCCESS);
        });
    }

    /**
     * What buying the pack of the route costs [userId] now: the one sum of the purchase and of its quote. Same permission (multi-tenant: the one who
     * pays) and same refusals for both; null: the person may not pay. A coupon the owner redeemed (not limited to plans or prices) takes something
     * off; its credit does not (it is for its plan).
     */
    private async packPurchaseOf(reqHandler: RequestHandler, jwt: JWTObject, userId: string): Promise<{ pack: CreditPack; coupon: CouponDiscount | null; total: number } | null> {
        if (isMultiTenant() && !(await getPermissionService().check(jwt.role, BILLING_PERMISSION, typeof jwt.org === "string" ? jwt.org : null)).allowed) return null;
        const pack = await this.packs.find(idParam(reqHandler.getRequest()) ?? 0);
        if (!pack.is_active) throw new CreditError("not_found", "The credit pack is not on sale");
        const coupon = isModuleActive("billing") ? await paymentServices().coupons.discountForPack(billingOwnerOf(userId).ownerId, pack.price, pack.currency) : null;
        return { pack, coupon, total: pack.price - (coupon?.discount ?? 0) };
    }

    /** GET /me/credits/packs/:id/quote: what its purchase would charge now (packPurchaseOf). It writes nothing. */
    async quotePack(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            const what = await this.packPurchaseOf(reqHandler, jwt, viewer.userId);
            if (!what) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            return httpExec.successAction(packQuoteToResponse(what.pack, what.coupon, what.total), "CREDITS_QUOTE");
        });
    }

    /**
     * POST /me/credits/packs/:id/purchase { provider?, flow?, payment_method_token?, manual_method?, return_host? }
     * Header Idempotency-Key required (the same key answers the first payment again; with another
     * request 422). The price comes from the pack, never from the client. The credits are added when
     * the payment succeeds (see tenshi/credits/CreditPurchases.ts). Multi-tenant: they are of the
     * organization, so it needs organization.billing (the owner and the admin).
     */
    async purchase(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            const what = await this.packPurchaseOf(reqHandler, jwt, viewer.userId);
            if (!what) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const { pack, coupon, total } = what;
            const req = reqHandler.getRequest();
            const key = requireIdempotencyKey(textQuery(req.header("idempotency-key"), 100));
            const owner = this.ownerOf(viewer.userId);
            // The fields of the body that choose how to pay (texts or null), also what the Idempotency-Key compares
            const body = Object.assign({}, req.body);
            const how = { provider: textOf(body.provider), flow: textOf(body.flow), payment_method_token: textOf(body.payment_method_token),
                          manual_method: textOf(body.manual_method) };
            const user = Object.assign({ email: null, first_name: null, last_name: null }, await new GenericRepository(User).findById(viewer.userId, true));
            const started = await paymentServices().payments.startPayment({
                userId: viewer.userId, customer: { id: viewer.userId, email: user.email, firstName: user.first_name, lastName: user.last_name },
                amount: total, currency: pack.currency,
                couponRedemptionId: coupon?.redemptionId ?? null, discountAmount: coupon?.discount ?? 0, description: `${textIn(pack, this.textLanguage(reqHandler)).name} (${pack.credits} AI credits)`,
                provider: how.provider, flow: how.flow, purpose: CREDIT_PACK_PURPOSE, organizationId: owner.tenantId,
                paymentMethodToken: how.payment_method_token, manualMethod: how.manual_method,
                idempotencyKey: key, context: eventContextOf(reqHandler.getResponse()),
                requestFingerprint: { pack_id: pack.id, ...how }, returnDomain: await organizationDomainService().returnDomainOf(body.return_host, owner.tenantId),
                // What the pack sells NOW is what the payment gives (a later change of the pack does not touch it)
                metadata: { credit_pack_id: String(pack.id), credits: String(pack.credits) },
            });
            return httpExec.successAction({ payment: paymentToResponse(started.payment, true), next_action: started.nextAction,
                                            credits: balanceToResponse(owner, await creditService().balanceOf(owner)) },
                started.payment.status === "unknown" ? "PAYMENT_BEING_VERIFIED_STARTED" : "CREDITS_PURCHASE_STARTED");
        });
    }

    //*************************************** */
    //   3.1.3: how the wallet pays by itself (multi-tenant: organization.billing)
    //*************************************** */

    /** GET /me/credits/auto-pay: what the owner chose and what it may choose */
    async autoPay(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await mayManageBilling(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            return httpExec.successAction(autoPayToResponse(await autoPayService().read(this.ownerOf(viewer.userId))), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** PUT /me/credits/auto-pay { mode, pack_id, threshold?, max_per_month?, overage_limit? }: the member who sends it pays the charges */
    async chooseAutoPay(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await mayManageBilling(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const owner = this.ownerOf(viewer.userId);
            await autoPayService().choose(owner, viewer.userId, parseAutoPayBody(reqHandler.getRequest().body));
            return httpExec.successAction(autoPayToResponse(await autoPayService().read(owner)), ConstHTTPRequest.UPDATE_SUCCESS);
        });
    }

    /** DELETE /me/credits/auto-pay: off (an overage owed is still charged when its month ends) */
    async turnOffAutoPay(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await mayManageBilling(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const owner = this.ownerOf(viewer.userId);
            await autoPayService().turnOff(owner);
            return httpExec.successAction(autoPayToResponse(await autoPayService().read(owner)), ConstHTTPRequest.DELETE_SUCCESS);
        });
    }

    /** POST /me/credits/auto-pay/retry: charges again what failed; when it succeeds the pause ends (402 payment_failed when it fails again) */
    async retryAutoPay(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await mayManageBilling(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const owner = this.ownerOf(viewer.userId);
            const payment = await autoPayService().retry(owner);
            return httpExec.successAction({ payment: paymentToResponse(payment, true), auto_pay: autoPayToResponse(await autoPayService().read(owner)) },
                                          ConstHTTPRequest.UPDATE_SUCCESS);
        });
    }

    /** GET /me/credits/caps: my monthly cap; who manages the billing also the caps of the wallet, the roles below it and the exceptions */
    async caps(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            const owner = this.ownerOf(viewer.userId);
            return httpExec.successAction(await new CreditCapAdminService().read(owner, await actorOf(jwt), await mayManageBilling(jwt),
                this.textLanguage(reqHandler)), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** PUT /me/credits/caps { scope, subject?, monthly_credits }: sets or removes (null) one cap (who manages the billing) */
    async setCap(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await mayManageBilling(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const owner = this.ownerOf(viewer.userId);
            const actor = await actorOf(jwt);
            const service = new CreditCapAdminService();
            await service.set(owner, actor, parseCapBody(reqHandler.getRequest().body));
            return httpExec.successAction(await service.read(owner, actor, true, this.textLanguage(reqHandler)), ConstHTTPRequest.UPDATE_SUCCESS);
        });
    }

    /** GET /credits/wallets/:ownerType/:ownerId?page=&size= (admin, credits.read): the wallet and its ledger */
    async wallet(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const owner = walletOwnerOf(reqHandler.getRequest());
            return httpExec.successAction({ ...balanceToResponse(owner, await creditService().balanceOf(owner)),
                                            history: await this.historyOf(reqHandler, owner) }, ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /**
     * POST /credits/wallets/:ownerType/:ownerId/adjust { amount, reason } (admin, credits.adjust;
     * Idempotency-Key required): a new row "adjust" of the ledger, always audited (credits.adjusted).
     */
    async adjust(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const req = reqHandler.getRequest();
            const owner = walletOwnerOf(req);
            const body = parseAdjustBody(req.body);
            const key = requireIdempotencyKey(textQuery(req.header("idempotency-key"), 100));
            const result = await creditService().adjust(owner, body.amount, body.reason, viewer.userId, `adjust:${viewer.userId}:${key}`);
            if (result.created) {
                await eventBus.publish("credits.adjusted", { id: result.entry.id, walletId: result.entry.wallet_id, owner: { type: owner.type, id: owner.id },
                                                             amount: body.amount, reason: body.reason, context: eventContextOf(reqHandler.getResponse()) });
            }
            return httpExec.successAction({ entry: entryToResponse(result.entry), credits: balanceToResponse(owner, await creditService().balanceOf(owner)) },
                "CREDITS_ADJUSTED");
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, CREDIT_RULES);
    }
}
