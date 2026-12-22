import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { Plan } from "@TenshiJS/entity/Plan";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { memoryListOf } from "@TenshiJS/helpers/RequestParams";
import { PLAN_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { planCatalog, planToResponse } from "@TenshiJS/billing/Plans";
import { planOptions } from "@TenshiJS/billing/PlanOptions";
import { requestLanguage } from "@TenshiJS/i18n/ActiveLanguages";
import { CatalogPlan, CatalogPrice } from "@TenshiJS/billing/PlanCatalog";
import { toDecimalString } from "@TenshiJS/payments/Money";
import { editableTranslations } from "@TenshiJS/i18n/Translations";
import { PlanAdminService } from "@TenshiJS/builtin/billing/services/PlanAdminService";
import { BILLING_ADMIN_RULES } from "@TenshiJS/builtin/billing/utils/BillingErrorRules";
import { BillingRuleError, parsePlanBody, parsePriceBody, rowIdOf } from "@TenshiJS/builtin/billing/validations/PlanValidations";

/** A price as the admin sees it (with its status and the ids of the providers). */
function adminPrice(price: CatalogPrice): Record<string, unknown> {
    return {
        id: price.id, plan_id: price.planId, type: price.type, amount: price.amount, amount_display: toDecimalString(price.amount, price.currency),
        per_seat: price.perSeat, currency: price.currency, interval: price.interval, interval_count: price.intervalCount, period_count: price.periodCount,
        trial_days: price.trialDays, provider_price_ids: price.providerPriceIds, status: price.status, sort_order: price.sortOrder,
    };
}

/** A plan as the admin sees it: the original texts with their translations, every price (also the archived ones), its state and whether it is public. */
function adminPlan(plan: CatalogPlan): Record<string, unknown> {
    return { ...planToResponse(plan, null), translations: editableTranslations(plan), is_public: plan.isPublic, status: plan.status, sort_order: plan.sortOrder, prices: plan.prices.map(adminPrice) };
}

/*
    The admin routes of the plans and their prices (see PlanRoutes.ts and
    PlanPriceRoutes.ts; made with the generator of automation/, then adapted). The rules are in
    PlanAdminService; every change is audited.
*/
export default class PlanController extends ActionController {

    constructor(private readonly plans: PlanAdminService = new PlanAdminService()) {
        super(Plan);
    }

    /**
     * B5: adds active_subscribers and trial_subscribers to the plans of one page. One grouped query for the whole page:
     * the current subscriptions (active / trialing) of the plans, by plan. A plan nobody uses has 0.
     */
    private async withSubscribers(plans: Array<Record<string, unknown>>): Promise<Array<Record<string, unknown>>> {
        if (plans.length === 0) return plans;
        const dataSource = await Database.getInstance();
        const rows: Array<{ plan_code: string; status: string; total: string | number }> = await dataSource.query(
            "SELECT plan_code, status, COUNT(*) AS total FROM subscriptions WHERE current_owner IS NOT NULL AND status IN ('active', 'trialing') " +
            "AND plan_code IN (?) GROUP BY plan_code, status", [plans.map(plan => String(plan.code))]);
        const count = (code: unknown, status: string) => Number(rows.find(row => row.plan_code === code && row.status === status)?.total ?? 0);
        return plans.map(plan => ({ ...plan, active_subscribers: count(plan.code, "active"), trial_subscribers: count(plan.code, "trialing") }));
    }

    /** The plan [id] as the admin sees it, read again after a change. */
    private async view(id: number): Promise<Record<string, unknown>> {
        const plan = (await planCatalog()).byId.get(id);
        if (!plan) throw new BillingRuleError("not_found", "The plan does not exist");
        return (await this.withSubscribers([adminPlan(plan)]))[0];
    }

    /** GET /plan/get_all: every plan (also the archived and private ones) with every price and its subscribers */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) => {
            const { rows, pagination } = memoryListOf(reqHandler.getRequest(), (await planCatalog()).plans.map(adminPlan), PLAN_LIST);
            return httpExec.successAction(await this.withSubscribers(rows), ConstHTTPRequest.GET_ALL_SUCCESS, pagination);
        });
    }

    /** GET /plan/options: what a plan can include, by name, in the language of the request (tenshi/billing/PlanOptions.ts). */
    async options(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) =>
            httpExec.successAction(await planOptions(requestLanguage(reqHandler.getRequest().headers["accept-language"])), ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** GET /plan/get?id= */
    async getOne(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ httpExec }) =>
            httpExec.successAction(await this.view(rowIdOf(reqHandler.getRequest())), ConstHTTPRequest.GET_BY_ID_SUCCESS));
    }

    /** POST /plan/add { code, name, description?, translations?, is_public?, is_default?, sort_order?, limits?, features?, credits? } */
    async create(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ httpExec }) => {
            const id = await this.plans.createPlan(parsePlanBody(reqHandler.getRequest().body, true), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(await this.view(id), "PLAN_CREATED");
        });
    }

    /** PUT /plan/edit?id= { name?, description?, translations?, is_public?, is_default?, sort_order?, limits?, features?, credits? } */
    async update(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.plans.updatePlan(id, parsePlanBody(reqHandler.getRequest().body, false), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(await this.view(id), "PLAN_UPDATED");
        });
    }

    /** POST /plan/archive?id= */
    async archive(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.plans.archivePlan(id, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(await this.view(id), "PLAN_ARCHIVED");
        });
    }

    /** DELETE /plan/delete?id= (only a plan nobody used) */
    async remove(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.plans.deletePlan(id, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction({ id, deleted: true }, "PLAN_DELETED");
        });
    }

    /** POST /plan_price/add { plan_id, type?, amount, currency, interval?, interval_count?, period_count?, trial_days?, provider_price_ids?, sort_order? } */
    async createPrice(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ httpExec }) => {
            const input = parsePriceBody(reqHandler.getRequest().body, true);
            const id = await this.plans.createPrice(input, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(adminPrice((await planCatalog()).pricesById.get(id) as CatalogPrice), "PLAN_PRICE_CREATED");
        });
    }

    /** PUT /plan_price/edit?id= (409 when the price was already used: archive it and create another) */
    async updatePrice(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.plans.updatePrice(id, parsePriceBody(reqHandler.getRequest().body, false), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(adminPrice((await planCatalog()).pricesById.get(id) as CatalogPrice), "PLAN_PRICE_UPDATED");
        });
    }

    /** POST /plan_price/archive?id= */
    async archivePrice(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.plans.archivePrice(id, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(adminPrice((await planCatalog()).pricesById.get(id) as CatalogPrice), "PLAN_PRICE_ARCHIVED");
        });
    }

    /** DELETE /plan_price/delete?id= (only a price nobody used) */
    async removePrice(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.plans.deletePrice(id, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction({ id, deleted: true }, "PLAN_PRICE_DELETED");
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, BILLING_ADMIN_RULES);
    }
}
