import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable, textOf } from "@TenshiJS/errors/answerRuleError";
import { TenantRequiredError } from "@TenshiJS/tenancy/TenantContext";
import { WebhookError } from "@TenshiJS/webhooks/WebhookService";
import { WEBHOOKS_FEATURE } from "@TenshiJS/webhooks/WebhookAccess";

/*
    The statuses of the errors of the webhook routes:

      not_found                                        404
      limit_reached                                    409  (data { reason: "limit_reached" })
      paused                                           409  (data { reason: "paused" }: resume the destination first)
      not_in_plan                                      403  (data { reason: "not_in_plan", feature: "webhooks" }: the screen offers "Change plan")
      forbidden                                        403  (?space=platform asked by someone who is not the super admin)
      not_configured                                   503  (what is missing goes only to the server log)
      invalid_url                                      400  (data { reason, problem }: invalid, scheme, https_only, credentials, too_long,
                                                            not_found or private, so the screen says what to fix; the info is for developers)
      invalid_events                                   400  (data { reason })
      invalid_request                                  400
      TenantRequiredError                              403  (multi-tenant: choose a company first)
*/
export const WEBHOOK_RULES: RuleTable[] = [
    {
        errorClass: WebhookError,
        codes: {
            not_found: { status: ConstStatusJson.NOT_FOUND, key: "WEBHOOK_NOT_FOUND" },
            // The reasons let a screen say in its own words what to fix (the info stays for developers)
            limit_reached: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.CONFLICT, textOf(error, httpExec), { reason: "limit_reached" }),
            invalid_url: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, textOf(error, httpExec),
                { reason: "invalid_url", problem: (error as WebhookError).problem ?? "invalid" }),
            invalid_events: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, textOf(error, httpExec), { reason: "invalid_events" }),
            not_configured: { status: ConstStatusJson.SERVICE_UNAVAILABLE, key: "WEBHOOK_NOT_CONFIGURED", log: true },
            paused: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.CONFLICT, textOf(error, httpExec), { reason: "paused" }),
            not_in_plan: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.FORBIDDEN, textOf(error, httpExec),
                { reason: "not_in_plan", feature: WEBHOOKS_FEATURE }),
            forbidden: ConstStatusJson.FORBIDDEN,
        },
        otherwise: ConstStatusJson.VALIDATIONS,
    },
    { errorClass: TenantRequiredError, codes: {}, otherwise: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.TENANT_REQUIRED } },
];
