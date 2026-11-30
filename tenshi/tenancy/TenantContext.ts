import { AsyncLocalStorage } from "async_hooks";
import type { EventContext } from "tenshi/events/TenshiEvents";

/*
    The organization (tenant) of the code that is running now, in multi-tenant mode.

    StartMiddleware keeps the organization of the token here for the whole request (AsyncLocalStorage
    follows the awaits, like the ambient transaction of TransactionScope.ts). GenericRepository reads
    it to keep every query of a tenant entity inside that organization (see TenantEntities.ts).

        runWithTenant(organizationId, work)   work acts on that organization (the request, or a flow
                                              that acts on another one: creating an organization,
                                              accepting an invitation)
        withoutTenant(reason, work)           work reads and changes the rows of EVERY organization:
                                              system jobs and the platform super admin only. It is
                                              explicit (it needs a reason) and, inside a request, the
                                              security audit writes it (tenant.bypassed).

    Fail closed: a query of a tenant entity with no organization here throws TenantRequiredError
    (the routes answer 403 TENANT_REQUIRED). There is never an implicit way around the filter.

    This file has no database imports on purpose (GenericRepository and the middlewares load it).
*/

/** What the running code knows about its organization. */
export interface TenantScope {
    /** The organization whose rows the code reaches (null: none chosen) */
    organizationId: string | null;
    /** Set inside withoutTenant(): why the rows of every organization can be reached */
    bypassReason: string | null;
    /** Who acts (the request), for the audit of a bypass; null for the system */
    context: EventContext | null;
}

/** A query of a tenant entity without an organization in the context (the request answers 403). */
export class TenantRequiredError extends Error {
    readonly code = "TENANT_REQUIRED";

    constructor(entity: string) {
        super(`The rows of ${entity} belong to an organization: choose one first (POST /me/organization)`);
        this.name = "TenantRequiredError";
    }
}

const storage = new AsyncLocalStorage<TenantScope>();

/** The scope of the running code, or null (no request, no runWithTenant). */
export function currentTenantScope(): TenantScope | null {
    return storage.getStore() ?? null;
}

/** The organization of the running code, or null. */
export function currentOrganizationId(): string | null {
    return currentTenantScope()?.organizationId ?? null;
}

/**
 * Runs [work] acting on [organizationId] (null = no organization: the tenant entities refuse to be
 * read). [context] is who acts (the one of the code that calls it, when not given).
 */
export function runWithTenant<T>(organizationId: string | null, work: () => T,
                                 context: EventContext | null = currentTenantScope()?.context ?? null): T {
    const id = typeof organizationId === "string" && organizationId !== "" ? organizationId : null;
    return storage.run({ organizationId: id, bypassReason: null, context }, work);
}

/**
 * Runs [work] reaching the rows of every organization. Only for the system (jobs, migrations) and
 * the platform super admin: write why in [reason]. Inside a request it writes the security event
 * tenant.bypassed (who, why, and the organization of the request).
 */
export async function withoutTenant<T>(reason: string, work: () => Promise<T>): Promise<T> {
    const why = typeof reason === "string" ? reason.trim() : "";
    if (why === "") {
        throw new Error("withoutTenant needs a reason (it is written to the audit)");
    }
    const outer = currentTenantScope();
    if (outer?.context?.actorId) {
        // Loaded here: the event bus must not be a dependency of the repositories
        const { eventBus } = require("tenshi/events/EventBus");
        await eventBus.publish("tenant.bypassed", {
            reason: why.slice(0, 200), organizationId: outer.organizationId, context: outer.context,
        });
    }
    return storage.run({ organizationId: null, bypassReason: why, context: outer?.context ?? null }, work);
}

/**
 * The organization the rows of a tenant entity must belong to now: the one of the context, or null
 * inside withoutTenant() (no filter). Throws TenantRequiredError when there is none (fail closed).
 */
export function requiredTenant(entity: string): string | null {
    const scope = currentTenantScope();
    if (scope?.bypassReason) return null;
    if (scope?.organizationId) return scope.organizationId;
    throw new TenantRequiredError(entity);
}
