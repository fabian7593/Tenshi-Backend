import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { defaultPlanCode, getPlan } from "@TenshiJS/billing/Plans";

/*
    B5: the numbers the platform list of organizations (GET /organization/get_all) shows next to each row: its active members,
    its plan and the state of its subscription, and its credit balance (only when the credits module is on). They are read with
    ONE grouped query per number for the whole page (never one per row), and an organization without a row in a table
    gets 0 / the default plan / no balance.
*/

export interface OrganizationNumbers {
    members_count: number;
    plan_code: string | null;
    plan_name: string | null;
    /** trialing, active or past_due; null when it has no current subscription (it is on the default plan) */
    subscription_status: string | null;
    /** 2.1r: the seats of its subscription (a plan per seat, or a gift with seats); null: the limit of the plan applies */
    seats: number | null;
    /** Credits left (null: the organization never had a wallet); the field is absent when the credits module is off */
    credit_balance?: number | null;
}

/** The numbers of the organizations [ids], by id. */
export async function organizationNumbers(ids: string[]): Promise<Map<string, OrganizationNumbers>> {
    const result = new Map<string, OrganizationNumbers>();
    if (ids.length === 0) return result;
    const dataSource = await Database.getInstance();
    const billing = moduleRegistry.isActive("billing");
    const credits = moduleRegistry.isActive("credits");

    const members = new Map<string, number>((await dataSource.query(
        "SELECT organization_id, COUNT(*) AS total FROM organization_members WHERE organization_id IN (?) AND status = 'active' AND is_deleted = 0 GROUP BY organization_id",
        [ids])).map((row: any) => [row.organization_id, Number(row.total)]));
    const subscriptions = new Map<string, { plan_code: string; status: string; quantity: number | null }>(billing ? (await dataSource.query(
        "SELECT current_owner, plan_code, status, quantity FROM subscriptions WHERE current_owner IN (?)", [ids]))
        .map((row: any) => [row.current_owner, { plan_code: row.plan_code, status: row.status, quantity: row.quantity === null ? null : Number(row.quantity) }]) : []);
    const balances = new Map<string, number>(credits ? (await dataSource.query(
        "SELECT owner_id, balance FROM credit_wallets WHERE owner_type = 'organization' AND owner_id IN (?) AND is_deleted = 0", [ids]))
        .map((row: any) => [row.owner_id, Number(row.balance)]) : []);

    const fallback = billing ? await defaultPlanCode() : null;
    for (const id of ids) {
        const subscription = subscriptions.get(id) ?? null;
        const planCode = subscription?.plan_code ?? fallback;
        const numbers: OrganizationNumbers = {
            members_count: members.get(id) ?? 0,
            plan_code: planCode,
            plan_name: planCode ? (await getPlan(planCode))?.name ?? null : null,
            subscription_status: subscription?.status ?? null,
            seats: subscription?.quantity ?? null,
        };
        if (credits) numbers.credit_balance = balances.get(id) ?? null;
        result.set(id, numbers);
    }
    return result;
}
