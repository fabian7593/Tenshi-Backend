import { withTransaction } from "tenshi/persistance/Transaction";
import { withoutTenant } from "tenshi/tenancy/TenantContext";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { agencyEnabled } from "tenshi/tenancy/AgencyAccess";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { defaultPlanCode, getPlan } from "tenshi/billing/Plans";
import { CreditOwner, organizationOwner, userOwner } from "tenshi/credits/CreditOwner";
import { addMonths } from "tenshi/credits/CreditMath";
import type { CreditService } from "tenshi/credits/CreditService";

/*
    The credits of the plan everybody starts with (the free one). A paid plan gives its credits when a period of its subscription starts
    (billing.period_started). Who never subscribed has no subscription and no periods, so its month is counted from the day the company (or
    the person, without companies) was created:

        created on November 3   ->   November 3 to December 3, December 3 to January 3...

    The rules, and why:
      - Once a month, never twice: the row of the ledger has the key free:<owner>:<first day>, and credit_wallets.free_until says until when it
        was already looked at.
      - They do not pile up: what is left at the end of the month is lost, also with CREDITS.ROLLOVER. A month that passed with the platform
        turned off is not given later.
      - Not in a month a paid plan already gave credits: who goes down to the free plan keeps what it had, and the free ones start with its next month.
      - Not to the client workspaces their agency pays for: they have the plan of the agency.
      - 0 credits in the plan means none: that is the switch.

    The job tenshi:credits looks every 5 minutes; a new company (or the first sign-in of a person) gets them at once.
*/

/** The most owners one run of the job handles (the rest waits for the next run). */
const BATCH = 500;

/** The month of an owner created on [created] that runs at [now]. */
export function freeMonthOf(created: Date, now: Date): { from: Date; to: Date } {
    let index = Math.max(0, (now.getUTCFullYear() - created.getUTCFullYear()) * 12 + now.getUTCMonth() - created.getUTCMonth());
    while (index > 0 && addMonths(created, index).getTime() > now.getTime()) index--;
    return { from: addMonths(created, index), to: addMonths(created, index + 1) };
}

/** The credits a month of the free plan gives, with its code; null: it gives none (or there are no plans). */
async function freeCredits(): Promise<{ plan: string; credits: number } | null> {
    if (!isModuleActive("billing")) return null;
    const plan = await defaultPlanCode();
    const credits = plan === null ? 0 : Number((await getPlan(plan))?.credits.ai ?? 0);
    return plan === null || credits <= 0 ? null : { plan, credits };
}

export class FreePlanCredits {
    constructor(private readonly credits: CreditService) {}

    /** The free month of every owner whose month started and was not looked at yet. Answers how many got credits. */
    async grantDue(now: Date = new Date()): Promise<number> {
        const free = await freeCredits();
        if (free === null) return 0;
        let granted = 0;
        for (const due of await this.dueOwners(now)) {
            try {
                if (await this.grantTo(due.owner, due.created, free, now)) granted++;
            } catch (error) {
                await insertLogBackend("grantDue", "FreePlanCredits", `The free credits of ${due.owner.type} ${due.owner.id} failed: ` +
                    (error instanceof Error ? error.message : String(error)), null, "ERROR", null, null).catch(() => undefined);
            }
        }
        return granted;
    }

    /** The same for one owner, now: a company that was just created, a person who signs in. */
    async grantNow(ownerId: string, now: Date = new Date()): Promise<boolean> {
        return withoutTenant("the free credits of a new owner", async () => {
            const free = await freeCredits();
            const [due] = free === null ? [] : await this.dueOwners(now, ownerId);
            return free === null || due === undefined ? false : this.grantTo(due.owner, due.created, free, now);
        });
    }

    /** The owners without a subscription whose month was not looked at yet ([ownerId]: only that one). */
    private async dueOwners(now: Date, ownerId: string | null = null): Promise<Array<{ owner: CreditOwner; created: Date }>> {
        const manager = await this.credits.repository.getEntityManager();
        const multi = isMultiTenant();
        // A workspace its agency pays for has the plan of the agency (the same rule as coveringAgencyOf)
        const covered = multi && agencyEnabled()
            ? "AND NOT (o.parent_id IS NOT NULL AND o.billing_mode = 'parent' AND o.transferred_at IS NULL AND EXISTS (SELECT 1 FROM organizations a WHERE a.id = o.parent_id " +
              "AND a.is_deleted = 0 AND a.status <> 'closed')) "
            : "";
        const from = multi ? "organizations o LEFT JOIN credit_wallets w ON w.owner_type = 'organization' AND w.owner_id = o.id WHERE o.is_deleted = 0 AND o.status = 'active' "
            : "users o LEFT JOIN credit_wallets w ON w.owner_type = 'user' AND w.owner_id = o.id WHERE o.is_deleted = 0 AND o.account_status = 'active' ";
        const rows: Array<{ id: string; created_date: string | Date }> = await manager.query(
            `SELECT o.id, o.created_date FROM ${from}AND (w.free_until IS NULL OR w.free_until <= ?) ` +
            `AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.current_owner = o.id) ${covered}${ownerId === null ? "" : "AND o.id = ? "}ORDER BY o.id LIMIT ?`,
            ownerId === null ? [now, BATCH] : [now, ownerId, 1]);
        return rows.map(row => ({ owner: multi ? organizationOwner(String(row.id)) : userOwner(String(row.id)), created: new Date(row.created_date) }));
    }

    private async grantTo(owner: CreditOwner, created: Date, free: { plan: string; credits: number }, now: Date): Promise<boolean> {
        const month = freeMonthOf(created, now);
        const day = month.from.toISOString().slice(0, 10);
        const repository = this.credits.repository;
        await repository.ensureWallet(owner);
        return withTransaction(async (manager) => {
            const wallet = await repository.lockWallet(manager, owner);
            if (wallet.free_until !== null && new Date(wallet.free_until).getTime() > now.getTime()) return false;
            await repository.setFreeUntil(manager, wallet.id, month.to);
            if (await repository.hadPlanCredits(manager, wallet.id, month.from)) return false;
            return this.credits.grantLocked(manager, wallet, {
                type: "grant", credits: free.credits, reason: `plan ${free.plan}`, reference: `free:${day}`, key: `free:${owner.type}:${owner.id}:${day}`,
                expiresAt: month.to, paymentId: null, createdBy: null,
            });
        });
    }
}
