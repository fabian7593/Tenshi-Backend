import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { AuditLog } from "@TenshiJS/entity/AuditLog";
import { ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { cacheInfo, cacheNamespace, cacheNamespaceNames, cacheStatistics } from "@TenshiJS/cache/CacheFactory";
import { CacheError } from "@TenshiJS/cache/ICacheStore";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { eventContextOf } from "@TenshiJS/events/EventContext";

/*
    The admin of the cache (see CacheRoutes.ts): the counters of every namespace and a way to empty
    one namespace or one tag of it. Emptying is audited (cache.cleared). The counters are the ones of
    the process that answers: in a cluster every process has its own.
*/
export default class CacheController extends ActionController {

    constructor() {
        // The actions of this controller are written to the audit trail (audit_logs)
        super(AuditLog);
    }

    /** GET /cache/stats -> { driver, prefix, namespaces: [{ namespace, hits, misses, ... hit_rate }] } */
    async stats(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const namespaces = cacheStatistics().map(({ hitRate, ...counters }) => ({ ...counters, hit_rate: hitRate }));
            return httpExec.successAction({ ...cacheInfo(), namespaces }, ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /**
     * DELETE /cache/namespaces/:name            empties a namespace
     * DELETE /cache/namespaces/:name/tags/:tag  removes the entries of a tag of that namespace
     * (in a namespace of the tenant, the tag of the organization of the request)
     */
    async clear(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const params = reqHandler.getRequest().params;
            const name = String(params.name ?? "");
            const tag = params.tag === undefined ? undefined : String(params.tag);
            if (!cacheNamespaceNames().includes(name)) {
                return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.CACHE_NAMESPACE_NOT_FOUND);
            }
            const store = cacheNamespace(name);
            let removed: number | null = null;
            if (tag === undefined) {
                await store.clear();
            } else {
                removed = await store.invalidateTag(tag);
            }
            await recordAudit({
                action: "cache.cleared", entity: "cache", entityId: name,
                changes: { namespace: name, tag: tag ?? null, removed },
                context: eventContextOf(reqHandler.getResponse()),
            });
            return httpExec.successAction({ namespace: name, tag: tag ?? null, removed }, ConstMessagesJson.CACHE_CLEARED);
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        if (error instanceof CacheError) {
            return httpExec.dynamicError(ConstStatusJson.VALIDATIONS, ConstMessagesJson.CACHE_INVALID_TAG);
        }
        return httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
    }
}
