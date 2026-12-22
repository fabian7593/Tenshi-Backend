import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { outsideTransaction } from "tenshi/persistance/TransactionScope";
import { CreditCap, CreditCapScope } from "tenshi/entity/CreditCap";
import { CreditOwner } from "tenshi/credits/CreditOwner";
import type { CreditRepository } from "tenshi/credits/CreditRepository";
import { CapRefusal, CreditError } from "tenshi/credits/CreditErrors";
import { ReservationCheck, ReservationState, creditService } from "tenshi/credits/CreditService";
import { EventBus, eventBus } from "tenshi/events/EventBus";
import { TenshiEventMap } from "tenshi/events/TenshiEvents";
import { systemContext } from "tenshi/events/EventContext";
import { insertLogBackend } from "tenshi/utils/logsUtils";

/*
    3.1.5, the monthly caps of the credits (table credit_caps). The owner of a wallet decides how much
    may be used in a calendar month (UTC):

        wallet   the whole wallet: every person and every action together ("the company: 2 000 a month")
        role     each person of a role, on its own ("Sales: 300 each"; 0 = that role uses no credits)
        user     one person: an exception that wins over the cap of its role (higher or lower)

    The roles and the exceptions are for the wallets of an organization (its members); the wallet of a
    person only has the cap of the wallet (a person who limits itself).

    The client workspaces an agency pays for use the wallet of the agency (CreditPayer.ts): the cap of the wallet counts them too, and a person
    of the agency has its cap also inside a client. The people of a client have no role in the agency, so they have no cap of their own.

    How "used" is measured: the reservations of the month (credit_reservations.created_date): what the
    settled ones charged, plus what the active ones hold. A call that failed (released) or never ended
    (expired) used nothing. The person of each reservation is credit_reservations.user_id.

    The check runs before every reservation with the wallet locked (setReservationCheck), so two calls
    of the same wallet never decide at the same time: a call whose ESTIMATE would pass a cap is refused
    before anything is held or sent to a model (CreditError "cap_reached", 402 with the exact cap). It
    may stop a little before the cap, never after it. A run of agents pauses the same way as without
    credits ("budget"). The calls that cost 0 credits hold nothing: only a cap of 0 refuses them
    (assertSomeCredits: "no AI" is no AI, even with a model that costs nothing).

    When a cap refuses a call the event credits.cap_reached is published once a month per cap and person
    (per process: a second server may tell it once more): the person is told, and the cap of the wallet
    also tells who pays.
*/

/** The scopes of a cap (credit_caps.scope). */
export const CAP_SCOPES: readonly CreditCapScope[] = Object.freeze(["wallet", "role", "user"]);

/** The most credits a cap can have (a mistake beyond this is refused, not stored). */
export const MAX_CAP_CREDITS = 1_000_000_000_000;

type CapRow = Pick<CreditCap, "scope" | "subject" | "monthly_credits">;

/** Whether the monthly caps work (CREDITS.CAPS.ENABLED). */
export function capsEnabled(): boolean {
    return ConfigManager.getInstance().getConfig().CREDITS.CAPS.ENABLED;
}

/** The first moment of the month of [now] (UTC). */
export function monthStartOf(now: Date): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** The first moment of the next month (UTC): when the caps start again. */
export function nextMonthOf(now: Date): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/** The cap of a person among [rows]: its own exception, else the one of its role [roleCode]; null = none. */
export function personCapOf(rows: CapRow[], userId: string | null, roleCode: string | null): { limit: number; source: "role" | "user" } | null {
    if (userId === null) return null;
    const own = rows.find(row => row.scope === "user" && row.subject === userId);
    if (own !== undefined) return { limit: Number(own.monthly_credits), source: "user" };
    const role = roleCode === null ? undefined : rows.find(row => row.scope === "role" && row.subject === roleCode);
    return role !== undefined ? { limit: Number(role.monthly_credits), source: "role" } : null;
}

/** The cap of the wallet among [rows] (null = none). */
export function walletCapOf(rows: CapRow[]): number | null {
    const row = rows.find(entry => entry.scope === "wallet");
    return row !== undefined ? Number(row.monthly_credits) : null;
}

/**
 * The cap that [amount] more credits would pass, or null. The cap of the wallet first (raising the cap of
 * the person would not help), then the one of the person. 0 credits only pass a cap of 0.
 */
export function capRefusalOf(input: {
    wallet: number | null; walletUsed: number;
    person: { limit: number; source: "role" | "user" } | null; personUsed: number;
    amount: number; now: Date;
}): CapRefusal | null {
    const passes = (limit: number, used: number) => limit === 0 || used + input.amount > limit;
    const resetsAt = nextMonthOf(input.now);
    if (input.wallet !== null && passes(input.wallet, input.walletUsed)) {
        return { cap: "wallet", source: "wallet", limit: input.wallet, used: input.walletUsed, resetsAt };
    }
    if (input.person !== null && passes(input.person.limit, input.personUsed)) {
        return { cap: "person", source: input.person.source, limit: input.person.limit, used: input.personUsed, resetsAt };
    }
    return null;
}

/** What a refusal says to the person (the API speaks English; the screen reads data.cap). */
export function capMessageOf(refusal: CapRefusal): string {
    if (refusal.cap === "wallet") {
        return refusal.limit === 0
            ? "The credits of this account are turned off this month (its cap is 0): who manages the billing can change it in the AI settings"
            : `The credits of this account for this month are used up (${refusal.used} of ${refusal.limit}): who manages the billing can raise the cap in the AI settings`;
    }
    if (refusal.limit === 0) {
        return "Your role does not use AI credits (its cap is 0): ask who manages your company";
    }
    return `Your credits for this month are used up (${refusal.used} of ${refusal.limit}): they start again on ${refusal.resetsAt.toISOString().slice(0, 10)}, ` +
        "or ask who manages your company to raise your cap";
}

export class CreditCapService {
    /** The refusals already told this process (month:wallet:cap:person) */
    private readonly told = new Set<string>();

    constructor(private readonly repository: CreditRepository,
                private readonly bus: Pick<EventBus<TenshiEventMap>, "publish"> = eventBus) {}

    /** The check of the reservations (CreditsModule runs it before the one of the runs). */
    check(): ReservationCheck {
        return state => this.checkReservation(state);
    }

    /** Throws CreditError "cap_reached" when [state] would pass a cap of its wallet. */
    async checkReservation(state: Pick<ReservationState, "owner" | "walletId" | "amount" | "userId" | "usedBy">, now: Date = new Date()): Promise<void> {
        if (!capsEnabled()) return;
        const manager = await this.repository.getEntityManager();
        const rows = await this.rowsOf(manager, state.walletId);
        if (rows.length === 0) return;
        const refusal = await this.refusalOf(manager, state.owner, state.walletId, rows, state.userId, state.amount, now);
        if (refusal !== null) this.refuse(state, refusal, now);
    }

    /**
     * A call that costs 0 credits holds nothing, so only a cap of 0 refuses it ("no AI": the role, the person or the
     * whole wallet). Reads without a lock: 0 credits can never pass any other cap.
     */
    async assertSomeCredits(owner: CreditOwner, userId: string | null, now: Date = new Date(), usedBy: string | null = null): Promise<void> {
        if (!capsEnabled()) return;
        const wallet = await this.repository.findWallet(owner);
        if (wallet === null) return;
        const manager = await this.repository.getEntityManager();
        const rows = (await this.rowsOf(manager, wallet.id)).filter(row => Number(row.monthly_credits) === 0);
        if (rows.length === 0) return;
        const refusal = await this.refusalOf(manager, owner, wallet.id, rows, userId, 0, now);
        if (refusal !== null) this.refuse({ owner, walletId: wallet.id, userId, usedBy }, refusal, now);
    }

    /** The caps of the wallet [walletId]. */
    async capsOf(walletId: number): Promise<CapRow[]> {
        return this.rowsOf(await this.repository.getEntityManager(), walletId);
    }

    /** The credits [walletId] used in the month of [now]: all of them, or the ones of [userId]. */
    async usedThisMonth(walletId: number, userId: string | null = null, now: Date = new Date()): Promise<number> {
        return this.usedOf(await this.repository.getEntityManager(), walletId, userId, now);
    }

    /** person -> the credits it used in the month of [now] (the people who used none are not there). */
    async usedByPerson(walletId: number, now: Date = new Date()): Promise<Map<string, number>> {
        const manager = await this.repository.getEntityManager();
        const rows: Array<{ user_id: string; used: unknown }> = await manager.query(
            `SELECT user_id, ${USED_SUM} AS used FROM credit_reservations WHERE wallet_id = ? AND created_date >= ? AND user_id IS NOT NULL AND is_deleted = 0 GROUP BY user_id`,
            [walletId, monthStartOf(now)]);
        return new Map(rows.map(row => [String(row.user_id), Number(row.used ?? 0)]));
    }

    /** The role of [userId] in the organization [organizationId] (null: not a member). */
    async roleOfMember(organizationId: string, userId: string): Promise<string | null> {
        return this.roleOf(await this.repository.getEntityManager(), organizationId, userId);
    }

    /** The cap of [userId] in the wallet of [owner] (its exception, else its role), and what it used this month. */
    async personOf(owner: CreditOwner, walletId: number, rows: CapRow[], userId: string, now: Date = new Date()):
            Promise<{ limit: number | null; source: "role" | "user" | null; used: number }> {
        const manager = await this.repository.getEntityManager();
        const roleCode = owner.type === "organization" ? await this.roleOf(manager, owner.id, userId) : null;
        const cap = owner.type === "organization" ? personCapOf(rows, userId, roleCode) : null;
        return { limit: cap?.limit ?? null, source: cap?.source ?? null, used: await this.usedOf(manager, walletId, userId, now) };
    }

    /**
     * Sets the cap [scope]/[subject] of the wallet of [owner] to [credits] a month; null removes it (no cap).
     * The caller checked who may do it. Answers the wallet id.
     */
    async set(owner: CreditOwner, scope: CreditCapScope, subject: string, credits: number | null, by: string): Promise<number> {
        if (!capsEnabled()) throw new CreditError("caps_unavailable", "The monthly caps of the credits are turned off on this platform (CREDITS.CAPS.ENABLED)");
        await this.repository.ensureWallet(owner);
        const wallet = await this.repository.findWallet(owner);
        if (wallet === null) throw new CreditError("not_found", "The wallet does not exist");
        const manager = await this.repository.getEntityManager();
        const key = scope === "wallet" ? "" : subject.slice(0, 100);
        if (credits === null) {
            await manager.query("DELETE FROM credit_caps WHERE wallet_id = ? AND scope = ? AND subject = ?", [wallet.id, scope, key]);
            return wallet.id;
        }
        await manager.query(
            "INSERT INTO credit_caps (wallet_id, tenant_id, scope, subject, monthly_credits, created_by) VALUES (?, ?, ?, ?, ?, ?) " +
            "ON DUPLICATE KEY UPDATE monthly_credits = VALUES(monthly_credits), created_by = VALUES(created_by)",
            [wallet.id, wallet.tenant_id, scope, key, credits, by.slice(0, 100)]);
        return wallet.id;
    }

    private async rowsOf(manager: EntityManager, walletId: number): Promise<CapRow[]> {
        const rows: Array<{ scope: string; subject: string; monthly_credits: unknown }> = await manager.query(
            "SELECT scope, subject, monthly_credits FROM credit_caps WHERE wallet_id = ?", [walletId]);
        return rows.map(row => ({ scope: row.scope as CreditCapScope, subject: String(row.subject), monthly_credits: Number(row.monthly_credits) }));
    }

    private async usedOf(manager: EntityManager, walletId: number, userId: string | null, now: Date): Promise<number> {
        const rows = userId === null
            ? await manager.query(`SELECT ${USED_SUM} AS used FROM credit_reservations WHERE wallet_id = ? AND created_date >= ? AND is_deleted = 0`,
                [walletId, monthStartOf(now)])
            : await manager.query(`SELECT ${USED_SUM} AS used FROM credit_reservations WHERE wallet_id = ? AND user_id = ? AND created_date >= ? AND is_deleted = 0`,
                [walletId, userId, monthStartOf(now)]);
        return Number(rows[0]?.used ?? 0);
    }

    private async roleOf(manager: EntityManager, organizationId: string, userId: string): Promise<string | null> {
        const rows: Array<{ role_code: string }> = await manager.query(
            "SELECT role_code FROM organization_members WHERE organization_id = ? AND user_id = ? AND is_deleted = 0 ORDER BY id LIMIT 1", [organizationId, userId]);
        return rows.length > 0 ? String(rows[0].role_code) : null;
    }

    private async refusalOf(manager: EntityManager, owner: CreditOwner, walletId: number, rows: CapRow[], userId: string | null,
                            amount: number, now: Date): Promise<CapRefusal | null> {
        const wallet = walletCapOf(rows);
        const hasPersonCaps = owner.type === "organization" && userId !== null && rows.some(row => row.scope !== "wallet");
        const person = hasPersonCaps ? personCapOf(rows, userId, await this.roleOf(manager, owner.id, userId as string)) : null;
        // Only what a cap needs is measured
        const walletUsed = wallet !== null && wallet > 0 ? await this.usedOf(manager, walletId, null, now) : 0;
        const personUsed = person !== null && person.limit > 0 ? await this.usedOf(manager, walletId, userId, now) : 0;
        return capRefusalOf({ wallet, walletUsed, person, personUsed, amount, now });
    }

    /** Tells it (once a month per cap and person, outside the transaction that rolls back) and throws. */
    private refuse(state: Pick<ReservationState, "owner" | "walletId" | "userId" | "usedBy">, refusal: CapRefusal, now: Date): never {
        const month = now.toISOString().slice(0, 7);
        const key = `${month}:${state.walletId}:${refusal.cap}:${refusal.cap === "person" ? state.userId ?? "" : ""}`;
        if (!this.told.has(key)) {
            if (this.told.size > 10_000) this.told.clear();
            this.told.add(key);
            const payload = {
                walletId: state.walletId, ownerType: state.owner.type, ownerId: state.owner.id,
                organizationId: state.owner.type === "organization" ? state.owner.id : null, userId: state.userId, usedBy: state.usedBy ?? null,
                cap: refusal.cap, source: refusal.source, limit: refusal.limit, used: refusal.used, month,
                resetsAt: refusal.resetsAt.toISOString(), context: systemContext(),
            };
            // The refusal rolls the transaction back, and an event published inside it would be dropped
            void outsideTransaction(() => this.bus.publish("credits.cap_reached", payload)).catch((error: unknown) =>
                insertLogBackend("refuse", "CreditCaps", `credits.cap_reached could not be published: ${error instanceof Error ? error.message : String(error)}`,
                    null, "ERROR", null, null).catch(() => undefined));
        }
        throw new CreditError("cap_reached", capMessageOf(refusal)).withCap(refusal);
    }
}

/** What the reservations of a month used: what the settled ones charged and what the active ones hold. */
const USED_SUM = "COALESCE(SUM(CASE WHEN status = 'settled' THEN consumed WHEN status = 'active' THEN amount ELSE 0 END), 0)";

let instance: CreditCapService | null = null;

/** The caps of the credits (one per process). */
export function creditCaps(): CreditCapService {
    if (instance === null) instance = new CreditCapService(creditService().repository);
    return instance;
}
