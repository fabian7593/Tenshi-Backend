import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import { ConstHTTPRequest, ConstMessagesJson } from "@TenshiJS/consts/Const";
import { CreditWallet } from "@TenshiJS/entity/CreditRecords";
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
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { requireIdempotencyKey } from "@TenshiJS/payments/PaymentService";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { BILLING_PERMISSION } from "@TenshiJS/builtin/billing/controllers/BillingController";
import { organizationDomainService } from "@TenshiJS/builtin/organization/services/OrganizationDomain";
import { paymentToResponse } from "@TenshiJS/builtin/payments/dtos/PaymentDTO";
import { packToResponse } from "@TenshiJS/builtin/credits/dtos/CreditPackDTO";
import { balanceToResponse, entryToResponse } from "@TenshiJS/builtin/credits/dtos/CreditDTO";
import { CreditPackAdminService } from "@TenshiJS/builtin/credits/services/CreditPackAdminService";
import { parseAdjustBody, walletOwnerOf } from "@TenshiJS/builtin/credits/validations/CreditValidations";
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

    /** A page of the ledger of [owner] with its pagination block ([names]: see entryToResponse). */
    private async historyOf(reqHandler: RequestHandler, owner: CreditOwner, names: ReadonlyMap<string, string> | null = null) {
        const { page, size } = pageOf(reqHandler.getRequest());
        const { rows, total } = await creditService().history(owner, page, size, listQueryOf(reqHandler.getRequest(), CREDIT_LEDGER_LIST));
        return { rows: rows.map(row => entryToResponse(row, names)), pagination: paginationOf(total, page, size) };
    }

    /** code -> name of the actions that have a name of their own in [language]. */
    private async actionNamesIn(language: Language): Promise<Map<string, string>> {
        const rows = (await creditActionPrices().all()).filter(row => row.translations[language]?.name !== undefined);
        return new Map(rows.map(row => [row.code, textIn(row, language).name]));
    }

    /** GET /me/credits -> { owner, balance, reserved, available, expiring_soon } */
    async myCredits(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const owner = this.ownerOf(viewer.userId);
            return httpExec.successAction(balanceToResponse(owner, await creditService().balanceOf(owner)), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** GET /me/credits/history?page=&size= (newest first; the actions named in the language of the request) */
    async myHistory(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) =>
            httpExec.successAction(await this.historyOf(reqHandler, this.ownerOf(viewer.userId), await this.actionNamesIn(this.textLanguage(reqHandler))),
                ConstHTTPRequest.GET_ALL_SUCCESS));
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

    /** 2.1p.2: POST /examples/credits/export: the sample of spendCredits("export_pdf") (the charge is reserved before this runs). */
    async actionExample(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const spend = reqHandler.getResponse().locals.creditSpend as { action: string; credits: number } | undefined;
            return httpExec.successAction({ done: true, action: reqHandler.getCreditAction(), credits: spend?.credits ?? 0 }, ConstHTTPRequest.INSERT_SUCCESS);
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
            if (isMultiTenant() && !(await getPermissionService().check(jwt.role, BILLING_PERMISSION, typeof jwt.org === "string" ? jwt.org : null)).allowed) {
                return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            }
            const req = reqHandler.getRequest();
            const key = requireIdempotencyKey(textQuery(req.header("idempotency-key"), 100));
            const pack = await this.packs.find(idParam(req) ?? 0);
            if (!pack.is_active) throw new CreditError("not_found", "The credit pack is not on sale");
            const owner = this.ownerOf(viewer.userId);
            // The fields of the body that choose how to pay (texts or null), also what the Idempotency-Key compares
            const body = Object.assign({}, req.body);
            const how = { provider: textOf(body.provider), flow: textOf(body.flow), payment_method_token: textOf(body.payment_method_token),
                          manual_method: textOf(body.manual_method) };
            const user = Object.assign({ email: null, first_name: null, last_name: null }, await new GenericRepository(User).findById(viewer.userId, true));
            // A coupon the owner redeemed (not limited to plans or prices) takes something off the pack; GET /me/coupons/quote?pack_id= says how much
            const coupon = isModuleActive("billing")
                ? await paymentServices().coupons.discountForPack(billingOwnerOf(viewer.userId).ownerId, pack.price, pack.currency)
                : null;
            const started = await paymentServices().payments.startPayment({
                userId: viewer.userId, customer: { id: viewer.userId, email: user.email, firstName: user.first_name, lastName: user.last_name },
                amount: pack.price - (coupon?.discount ?? 0), currency: pack.currency,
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
