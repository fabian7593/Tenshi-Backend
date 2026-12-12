import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import { ConstHTTPRequest, ConstMessagesJson } from "@TenshiJS/consts/Const";
import { PaymentMethod } from "@TenshiJS/entity/PaymentMethod";
import { User } from "@TenshiJS/entity/User";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { idParam } from "@TenshiJS/helpers/RequestParams";
import { billingOwnerOf } from "@TenshiJS/billing/BillingOwner";
import { mayManageBilling } from "@TenshiJS/builtin/billing/controllers/BillingController";
import { organizationDomainService } from "@TenshiJS/builtin/organization/services/OrganizationDomain";
import { PAYMENT_RULES } from "@TenshiJS/builtin/payments/utils/PaymentErrorRules";
import { paymentServices } from "@TenshiJS/payments";
import { methodView } from "@TenshiJS/payments/PaymentMethodService";
import { PaymentCustomer } from "@TenshiJS/payments/PaymentTypes";

/*
    2.1x. The saved payment methods of the payer (see PaymentRoutes.ts). They belong to the billing owner (the user in single mode, the
    organization in multi-tenant mode, where they need organization.billing like the rest of the billing):

      GET    /me/payment_methods                 the methods, the providers that can save one now, whether the plan renews by itself
      POST   /me/payment_methods { provider, return_host? }    Idempotency-Key: a pending method and the next action of the provider
      POST   /me/payment_methods/:id/confirm { return? }       reads it at the provider: brand, last 4, expiry, wallet
      PATCH  /me/payment_methods/:id { role }    "principal", "backup" or null: answers the list
      DELETE /me/payment_methods/:id             removes it (409 principal_in_use / last_method_in_use): answers the list
*/

/** The most query parameters of the return of a provider that are read, and the longest value. */
const MAX_RETURN_PARAMS = 20;
const MAX_RETURN_VALUE = 300;

/** The query of the return of the provider's page, as the front end sends it: only short texts. */
function returnParamsOf(sent: unknown): Record<string, string> {
    const params: Record<string, string> = {};
    if (!sent || typeof sent !== "object" || Array.isArray(sent)) return params;
    for (const [key, value] of Object.entries(sent as Record<string, unknown>).slice(0, MAX_RETURN_PARAMS)) {
        if (typeof value === "string" && key.length <= 60 && value.length <= MAX_RETURN_VALUE) params[key] = value;
    }
    return params;
}

export default class PaymentMethodController extends ActionController {

    constructor() {
        super(PaymentMethod);
    }

    private get methods() {
        return paymentServices().methods;
    }

    /** The customer data of the payer (never card data). */
    private async customerOf(userId: string): Promise<PaymentCustomer> {
        const user: User | null = await new GenericRepository(User).findById(userId, true);
        return { id: userId, email: user?.email ?? null, firstName: user?.first_name ?? null, lastName: user?.last_name ?? null };
    }

    /** GET /me/payment_methods */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await mayManageBilling(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            return httpExec.successAction(await this.methods.list(billingOwnerOf(viewer.userId)), ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /** POST /me/payment_methods { provider, return_host? } (Idempotency-Key required) */
    async add(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await mayManageBilling(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const req = reqHandler.getRequest();
            const body = req.body ?? {};
            const owner = billingOwnerOf(viewer.userId);
            // The custom domain of the company to come back to (2.1r.2): one that does not count is ignored, never an error
            const returnDomain = await organizationDomainService().returnDomainOf(body.return_host, owner.tenantId);
            const { method, nextAction } = await this.methods.start(owner, await this.customerOf(viewer.userId), body.provider,
                req.header("idempotency-key"), returnDomain, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction({ id: Number(method.id), next_action: nextAction }, "PAYMENT_METHOD_STARTED");
        });
    }

    /** POST /me/payment_methods/:id/confirm { return? } */
    async confirm(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await mayManageBilling(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const req = reqHandler.getRequest();
            const id = idParam(req);
            if (id === null) return httpExec.paramsError();
            const method = await this.methods.confirm(billingOwnerOf(viewer.userId), id, returnParamsOf(req.body?.return),
                await this.customerOf(viewer.userId), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(methodView(method), "PAYMENT_METHOD_SAVED");
        });
    }

    /** PATCH /me/payment_methods/:id { role } */
    async update(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await mayManageBilling(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const req = reqHandler.getRequest();
            const id = idParam(req);
            if (id === null) return httpExec.paramsError();
            const body = req.body ?? {};
            const role = Object.prototype.hasOwnProperty.call(body, "role") ? body.role : undefined;
            const list = await this.methods.setRole(billingOwnerOf(viewer.userId), id, role, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(list, "PAYMENT_METHOD_UPDATED");
        });
    }

    /** DELETE /me/payment_methods/:id */
    async remove(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await mayManageBilling(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const list = await this.methods.remove(billingOwnerOf(viewer.userId), id, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(list, "PAYMENT_METHOD_REMOVED");
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, PAYMENT_RULES);
    }
}
