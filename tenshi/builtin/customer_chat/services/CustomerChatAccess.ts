import { config } from "@TenshiJS/index";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { ORGANIZATION_SPACE_PREFIX } from "@TenshiJS/ai/rag/RagSpace";
import { ownerPlanOf } from "@TenshiJS/billing/OwnerPlan";
import { getPlan } from "@TenshiJS/billing/Plans";
import { customerChatStore, organizationOfSpace } from "@TenshiJS/builtin/customer_chat/services/CustomerChatStore";
import { CustomerChatError } from "@TenshiJS/builtin/customer_chat/utils/CustomerChatErrors";
import { CUSTOMER_CHAT_FEATURE, CUSTOMER_CHAT_METRIC } from "@TenshiJS/builtin/customer_chat/utils/CustomerChatPermissions";

/*
    Whose chat it is and how much of it the plan allows. The four levels of spec 130 (section 2):
        project      MODULES.customer_chat (off by default)
        super admin  the plans that include it (feature "customer_chat") and how many conversations a month (limit
                     customer_chat_conversations_per_month); with the module billing off, or CUSTOMER_CHAT.BY_PLAN false, every company
        company      turns it on and sets its own monthly limit, never above the one of its plan
        person       nothing
*/

/** The space of the request: the company in multi-tenant mode, the account in single mode (the same owner as the sources and the credits). */
export function spaceOfRequest(userId: string): string {
    if (!isMultiTenant()) return userId;
    const organizationId = currentOrganizationId();
    if (organizationId === null) throw CustomerChatError.conflict("The chat for the customers belongs to a company: choose one first").with({ reason: "no_company" });
    return `${ORGANIZATION_SPACE_PREFIX}${organizationId}`;
}

/** The owner of the plan of [space]: the organization, or the account in single mode. */
export function ownerOfSpace(space: string): string {
    return organizationOfSpace(space) ?? space;
}

/** The user id the AI calls of [space] carry: none in multi-tenant mode (the company of the tenant pays), the account in single mode. */
export function callerOfSpace(space: string): string | null {
    return organizationOfSpace(space) === null ? space : null;
}

export interface ChatPlan {
    /** The plan of the company includes the chat */
    included: boolean;
    /** The conversations of a month its plan allows (null: no limit) */
    planLimit: number | null;
}

/** What the plan of [space] allows. */
export async function planOfSpace(space: string): Promise<ChatPlan> {
    if (!isModuleActive("billing")) return { included: true, planLimit: null };
    const plan = await getPlan((await ownerPlanOf(ownerOfSpace(space))).code);
    const limit = plan?.limits?.[CUSTOMER_CHAT_METRIC];
    const planLimit = limit === undefined || limit === null ? null : Number(limit);
    if (!config.CUSTOMER_CHAT.BY_PLAN) return { included: true, planLimit };
    return { included: plan !== null && plan.features.includes(CUSTOMER_CHAT_FEATURE), planLimit };
}

/** The first moment of this month (UTC): the conversations of the month count from it. */
export function monthStart(now: Date = new Date()): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** The first moment of the next month (UTC), when the count starts again. */
export function nextMonthStart(now: Date = new Date()): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/** The lower of the limit of the plan and the one of the company (null: none). */
export function effectiveLimit(planLimit: number | null, ownLimit: number | null): number | null {
    if (planLimit === null) return ownLimit;
    if (ownLimit === null) return planLimit;
    return Math.min(planLimit, ownLimit);
}

export interface ChatUsage {
    used: number;
    limit: number | null;
    plan_limit: number | null;
    resets_at: string;
}

/** The conversations of this month of [space] and its limit. */
export async function usageOfSpace(space: string, plan: ChatPlan, ownLimit: number | null): Promise<ChatUsage> {
    const now = new Date();
    return {
        used: await customerChatStore().countSince(space, monthStart(now)),
        limit: effectiveLimit(plan.planLimit, ownLimit),
        plan_limit: plan.planLimit,
        resets_at: nextMonthStart(now).toISOString(),
    };
}
