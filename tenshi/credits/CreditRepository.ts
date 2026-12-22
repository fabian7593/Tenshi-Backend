import { EntityManager, In, Not } from "typeorm";
import { ListQuery, withListQuery } from "tenshi/generics/ListQuery";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from "tenshi/entity/CreditRecords";
import { CreditOwner } from "tenshi/credits/CreditOwner";
import { CreditRate, LotLeft } from "tenshi/credits/CreditMath";
import { CreditError } from "tenshi/credits/CreditErrors";

/*
    The SQL of the credits. The methods with [manager] work inside the transaction of
    CreditService, which always locks the wallet first (FOR UPDATE) and then its reservation or lot:
    every movement of one wallet waits for the one before it.

    The ledger (credit_ledger) is INSERT ONLY: this file has one method that writes it
    (insertEntry) and none that updates or deletes it.

    Multi-tenant: the rows carry the organization in tenant_id, but they are always reached through
    the wallet of the owner of the request (or of the payment, the period, the job), never by a
    filter of the request: these queries do not go through the filter of GenericRepository.
*/

/** 3.1.3: the period a lot of the plan came from, and its subscription now. */
export interface PeriodOfLot {
    periodId: number;
    periodPlan: string;
    subscriptionId: number;
    status: string;
    planCode: string;
    priceId: number | null;
    paused: boolean;
    currentStart: Date;
    currentEnd: Date;
}

/** 3.1.27: credits somebody bought that expire soon, with their owner. */
export interface ExpiringLot {
    id: number;
    walletId: number;
    ownerType: string;
    ownerId: string;
    tenantId: string | null;
    credits: number;
    expiresAt: Date;
}

/** 3.1.3: a period longer than a month that runs now. */
export interface LongPeriod {
    periodId: number;
    subscriptionId: number;
    tenantId: string | null;
    ownerId: string;
    planCode: string;
    start: Date;
    end: Date;
    trial: boolean;
}

function lotOf(row: any): CreditLot {
    return Object.assign(new CreditLot(), row, { credits: Number(row.credits), remaining: Number(row.remaining) });
}

export class CreditRepository extends GenericRepository {

    constructor() {
        super(CreditWallet);
    }

    //*************************************** */
    //   Wallets
    //*************************************** */

    /**
     * Creates the wallet of [owner] when it has none, in its own statement (two requests at once
     * write one row: the owner is unique). Called before the transaction that locks it.
     */
    async ensureWallet(owner: CreditOwner): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query("INSERT IGNORE INTO credit_wallets (owner_type, owner_id, tenant_id) VALUES (?, ?, ?)",
            [owner.type, owner.id, owner.tenantId]);
    }

    /** The wallet of [owner], or null (no lock: for reading). */
    async findWallet(owner: CreditOwner): Promise<CreditWallet | null> {
        const manager = await this.getEntityManager();
        return manager.findOne(CreditWallet, { where: { owner_type: owner.type, owner_id: owner.id } });
    }

    /** The wallet of [owner], locked (it must exist: ensureWallet first). */
    async lockWallet(manager: EntityManager, owner: CreditOwner): Promise<CreditWallet> {
        return manager.findOneOrFail(CreditWallet, { where: { owner_type: owner.type, owner_id: owner.id }, lock: { mode: "pessimistic_write" } });
    }

    async lockWalletById(manager: EntityManager, id: number): Promise<CreditWallet> {
        return manager.findOneOrFail(CreditWallet, { where: { id }, lock: { mode: "pessimistic_write" } });
    }

    /** Writes the two numbers of the wallet (after its movements were written). */
    async saveNumbers(manager: EntityManager, wallet: CreditWallet): Promise<void> {
        await manager.query("UPDATE credit_wallets SET balance = ?, reserved = ? WHERE id = ?", [wallet.balance, wallet.reserved, wallet.id]);
    }

    /** 3.1.27: takes the notice "the credits ran out" of the wallet [id] (true for exactly one caller, until credits come in again). */
    async claimExhausted(id: number, now: Date): Promise<boolean> {
        const manager = await this.getEntityManager();
        const result: any = await manager.query("UPDATE credit_wallets SET exhausted_notified_at = ? WHERE id = ? AND exhausted_notified_at IS NULL", [now, id]);
        return Number(result?.affectedRows ?? result?.changedRows ?? 0) === 1;
    }

    /** Takes the notice "most of the credits are used" of the wallet [id] (true for exactly one caller, until there are enough again). */
    async claimLow(id: number, now: Date): Promise<boolean> {
        const manager = await this.getEntityManager();
        const result: any = await manager.query("UPDATE credit_wallets SET low_notified_at = ? WHERE id = ? AND low_notified_at IS NULL", [now, id]);
        return Number(result?.affectedRows ?? result?.changedRows ?? 0) === 1;
    }

    /** There are enough credits again: the next time they are low it is told again. */
    async clearLow(id: number): Promise<void> {
        await (await this.getEntityManager()).query("UPDATE credit_wallets SET low_notified_at = NULL WHERE id = ?", [id]);
    }

    /** The wallet [id] (no lock: for reading), or null. */
    async walletById(id: number): Promise<CreditWallet | null> {
        return (await this.getEntityManager()).findOne(CreditWallet, { where: { id } });
    }

    /** The month of the free plan of the wallet [id] is looked at until [until]. */
    async setFreeUntil(manager: EntityManager, id: number, until: Date): Promise<void> {
        await manager.query("UPDATE credit_wallets SET free_until = ? WHERE id = ?", [until, id]);
    }

    /** Whether a plan gave credits to the wallet [id] that came, or still counted, after [since]. */
    async hadPlanCredits(manager: EntityManager, id: number, since: Date): Promise<boolean> {
        const rows = await manager.query("SELECT id FROM credit_lots WHERE wallet_id = ? AND source = 'grant' AND (created_date >= ? OR expires_at > ?) LIMIT 1", [id, since, since]);
        return rows.length > 0;
    }

    /** Credits came in: the next time they run out it is told again. */
    async clearExhausted(manager: EntityManager, id: number): Promise<void> {
        await manager.query("UPDATE credit_wallets SET exhausted_notified_at = NULL WHERE id = ?", [id]);
    }

    //*************************************** */
    //   Ledger (insert only)
    //*************************************** */

    async entryByKey(manager: EntityManager, key: string): Promise<CreditLedgerEntry | null> {
        return manager.findOne(CreditLedgerEntry, { where: { idempotency_key: key } });
    }

    /** The only write of the ledger: a new row. Answers its id. */
    async insertEntry(manager: EntityManager, row: Omit<CreditLedgerEntry, "id" | "created_date">): Promise<number> {
        const result = await manager.insert(CreditLedgerEntry, row);
        return Number(result.identifiers[0].id);
    }

    /** A page of the rows of a wallet, newest first. */
    async entriesOf(walletId: number, page: number, size: number, list: ListQuery | null = null, holds: boolean = true): Promise<{ rows: CreditLedgerEntry[]; total: number }> {
        const manager = await this.getEntityManager();
        // Without the holds: what was only kept apart while the AI worked. A filter by type still finds them: leaving them out is a view,
        // not a limit of what the owner may read, and a filter of the list only narrows the where of the route (listWhere)
        const byType = list !== null && list.conditions.some(condition => condition.column === "type");
        const where = holds || byType ? { wallet_id: walletId } : { wallet_id: walletId, type: Not(In(["reserve", "release"])) };
        const options = { where, order: { id: "DESC" as const }, skip: (page - 1) * size, take: size };
        const [rows, total] = await manager.findAndCount(CreditLedgerEntry, list === null ? options : withListQuery(options, list));
        return { rows, total };
    }

    /** What the client workspace [clientId] used of the credits of its agency (rows "consume"), a page, newest first. */
    async entriesUsedBy(clientId: string, page: number, size: number): Promise<{ rows: CreditLedgerEntry[]; total: number }> {
        const manager = await this.getEntityManager();
        const [rows, total] = await manager.findAndCount(CreditLedgerEntry,
            { where: { used_by_organization_id: clientId, type: "consume" }, order: { id: "DESC" }, skip: (page - 1) * size, take: size });
        return { rows, total };
    }

    /** The credits the client workspace [clientId] used of its agency since [since]. */
    async usedByClient(clientId: string, since: Date): Promise<number> {
        const manager = await this.getEntityManager();
        const [row] = await manager.query("SELECT COALESCE(-SUM(amount), 0) AS used FROM credit_ledger WHERE used_by_organization_id = ? AND type = 'consume' AND created_date >= ?",
            [clientId, since]);
        return Number(row?.used ?? 0);
    }

    /** Client workspace -> the credits of the wallet [walletId] it used since [since]; null = the owner of the wallet. */
    async usedByEach(walletId: number, since: Date): Promise<Map<string | null, number>> {
        const manager = await this.getEntityManager();
        const rows: Array<{ client: string | null; used: unknown }> = await manager.query("SELECT used_by_organization_id AS client, COALESCE(-SUM(amount), 0) AS used " +
            "FROM credit_ledger WHERE wallet_id = ? AND type = 'consume' AND created_date >= ? GROUP BY used_by_organization_id", [walletId, since]);
        return new Map(rows.map(row => [row.client === null ? null : String(row.client), Number(row.used)]));
    }

    //*************************************** */
    //   Lots
    //*************************************** */

    async insertLot(manager: EntityManager, row: Pick<CreditLot, "wallet_id" | "tenant_id" | "ledger_id" | "source" | "payment_id" | "credits" | "remaining" | "expires_at">): Promise<void> {
        await manager.insert(CreditLot, row);
    }

    /**
     * The lots of a wallet with credits left, locked, in the order they are used: the ones that expire first, the ones that never expire last.
     * 3.1.14: [source] = only the lots of that source ("purchase").
     */
    async lotsWithCredits(manager: EntityManager, walletId: number, source: string | null = null): Promise<LotLeft[]> {
        const rows = source === null
            ? await manager.query("SELECT * FROM credit_lots WHERE wallet_id = ? AND remaining > 0 ORDER BY expires_at IS NULL, expires_at, id FOR UPDATE", [walletId])
            : await manager.query("SELECT * FROM credit_lots WHERE wallet_id = ? AND source = ? AND remaining > 0 ORDER BY expires_at IS NULL, expires_at, id FOR UPDATE",
                [walletId, source]);
        return rows.map(lotOf);
    }

    /**
     * 3.1.14: the credits left in the lots of [source] of the wallet [walletId] that no reservation paid only by them
     * holds ([manager]: the one of the transaction that locked the wallet).
     */
    async freeCreditsFrom(manager: EntityManager, walletId: number, source: string): Promise<number> {
        const [row] = await manager.query(
            "SELECT COALESCE((SELECT SUM(remaining) FROM credit_lots WHERE wallet_id = ? AND source = ? AND remaining > 0), 0) - "
            + "COALESCE((SELECT SUM(amount) FROM credit_reservations WHERE wallet_id = ? AND status = 'active' AND lot_source = ?), 0) AS free",
            [walletId, source, walletId, source]);
        return Math.max(0, Number(row?.free ?? 0));
    }

    /** 3.1.14: the same for the wallet of [owner], without a lock (0 when it has no wallet). */
    async freeCreditsOf(owner: CreditOwner, source: string): Promise<number> {
        const wallet = await this.findWallet(owner);
        return wallet === null ? 0 : this.freeCreditsFrom(await this.getEntityManager(), wallet.id, source);
    }

    async setLotRemaining(manager: EntityManager, id: number, remaining: number): Promise<void> {
        await manager.query("UPDATE credit_lots SET remaining = ? WHERE id = ?", [remaining, id]);
    }

    /** The lot of the pack a payment bought, or null (no lock: to know its wallet). */
    async lotOfPayment(manager: EntityManager, paymentId: number): Promise<CreditLot | null> {
        const rows = await manager.query("SELECT * FROM credit_lots WHERE payment_id = ? LIMIT 1", [paymentId]);
        return rows.length > 0 ? lotOf(rows[0]) : null;
    }

    async lockLot(manager: EntityManager, id: number): Promise<CreditLot> {
        const rows = await manager.query("SELECT * FROM credit_lots WHERE id = ? FOR UPDATE", [id]);
        return lotOf(rows[0]);
    }

    /** The lots whose credits expired before [now] and still have some (every owner: the job). */
    async dueLots(now: Date, limit: number): Promise<Array<{ id: number; wallet_id: number }>> {
        const manager = await this.getEntityManager();
        return manager.query("SELECT id, wallet_id FROM credit_lots WHERE expires_at <= ? AND remaining > 0 ORDER BY id LIMIT ?", [now, limit]);
    }

    /**
     * 3.1.27: the credits bought (lots "purchase") that expire within [days] and whose owner was not told, the ones of one wallet together.
     * A pack that lasts little waits for the last third of its life, so nobody is told the day they buy it.
     */
    async boughtExpiringSoon(now: Date, days: number, limit: number): Promise<ExpiringLot[]> {
        const manager = await this.getEntityManager();
        const rows: any[] = await manager.query(
            "SELECT l.id, l.wallet_id, l.remaining, l.expires_at, w.owner_type, w.owner_id, w.tenant_id FROM credit_lots l INNER JOIN credit_wallets w ON w.id = l.wallet_id " +
            "WHERE l.source = 'purchase' AND l.remaining > 0 AND l.expiry_notified_at IS NULL AND l.is_deleted = 0 AND l.expires_at > ? " +
            "AND l.expires_at <= DATE_ADD(?, INTERVAL LEAST(?, CEIL(DATEDIFF(l.expires_at, l.created_date) / 3)) DAY) ORDER BY l.wallet_id, l.expires_at, l.id LIMIT ?",
            [now, now, days, limit]);
        return rows.map(row => ({ id: Number(row.id), walletId: Number(row.wallet_id), ownerType: String(row.owner_type), ownerId: String(row.owner_id),
                                  tenantId: row.tenant_id ?? null, credits: Number(row.remaining), expiresAt: new Date(row.expires_at) }));
    }

    /** Takes that notice for the lot [id] (true for exactly one caller). */
    async claimExpiryNotice(id: number, now: Date): Promise<boolean> {
        const manager = await this.getEntityManager();
        const result: any = await manager.query("UPDATE credit_lots SET expiry_notified_at = ? WHERE id = ? AND expiry_notified_at IS NULL", [now, id]);
        return Number(result?.affectedRows ?? result?.changedRows ?? 0) === 1;
    }

    //*************************************** */
    //   3.1.3: rollover and the months of a long period
    //*************************************** */

    /** The period of the plan a ledger row granted ("period:<id>" or "period:<id>:m<k>"), with its subscription now. */
    async periodOfEntry(manager: EntityManager, ledgerId: number): Promise<PeriodOfLot | null> {
        const rows = await manager.query(
            "SELECT p.id AS period_id, p.plan_code AS period_plan, s.id AS subscription_id, s.status, s.plan_code, s.price_id, " +
            "s.current_period_start, s.current_period_end, s.paused_at FROM credit_ledger l " +
            "JOIN subscription_periods p ON l.reference = CONCAT('period:', p.id) OR l.reference LIKE CONCAT('period:', p.id, ':m%') " +
            "JOIN subscriptions s ON s.id = p.subscription_id WHERE l.id = ? LIMIT 1", [ledgerId]);
        if (rows.length === 0) return null;
        const row = rows[0];
        return {
            periodId: Number(row.period_id), periodPlan: String(row.period_plan), subscriptionId: Number(row.subscription_id), status: String(row.status),
            planCode: String(row.plan_code), priceId: row.price_id === null ? null : Number(row.price_id), paused: row.paused_at !== null,
            currentStart: new Date(row.current_period_start), currentEnd: new Date(row.current_period_end),
        };
    }

    /** The credits a wallet carries now from earlier periods (lots "rollover" that did not expire yet). */
    async carriedCredits(manager: EntityManager, walletId: number, now: Date): Promise<number> {
        const rows = await manager.query("SELECT COALESCE(SUM(remaining), 0) AS carried FROM credit_lots WHERE wallet_id = ? AND source = 'rollover' " +
                                         "AND remaining > 0 AND expires_at > ?", [walletId, now]);
        return Number(rows[0]?.carried ?? 0);
    }

    /** The lots of [source] with credits left of a wallet (no lock: each one is locked when it expires). */
    async lotsOfSource(walletId: number, source: string): Promise<Array<{ id: number }>> {
        const manager = await this.getEntityManager();
        return manager.query("SELECT id FROM credit_lots WHERE wallet_id = ? AND source = ? AND remaining > 0 ORDER BY id", [walletId, source]);
    }

    /**
     * The last period of each subscription that runs now and lasts more than a month (an annual plan): the
     * job gives its credits every month. A trial says so (its credits have the cap of a trial).
     */
    async longPeriods(now: Date, limit: number): Promise<LongPeriod[]> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT p.id, p.subscription_id, p.tenant_id, p.owner_id, p.plan_code, p.period_start, p.period_end, s.status FROM subscription_periods p " +
            "JOIN subscriptions s ON s.id = p.subscription_id " +
            "WHERE p.period_start <= ? AND p.period_end > ? AND p.period_end > DATE_ADD(p.period_start, INTERVAL 31 DAY) " +
            "AND s.status IN ('active', 'trialing', 'past_due') AND s.paused_at IS NULL " +
            "AND p.id = (SELECT MAX(q.id) FROM subscription_periods q WHERE q.subscription_id = p.subscription_id) ORDER BY p.id LIMIT ?", [now, now, limit]);
        return rows.map((row: any) => ({
            periodId: Number(row.id), subscriptionId: Number(row.subscription_id), tenantId: row.tenant_id ?? null, ownerId: String(row.owner_id),
            planCode: String(row.plan_code), start: new Date(row.period_start), end: new Date(row.period_end), trial: row.status === "trialing",
        }));
    }

    /** Whether the subscription of a period is a free trial now. */
    async isTrial(subscriptionId: number): Promise<boolean> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT status FROM subscriptions WHERE id = ?", [subscriptionId]);
        return rows[0]?.status === "trialing";
    }

    /** What expires before [until], by date (GET /me/credits). */
    /** 3.1.27: the credits that came and still count at [now]: the ones of a period until it ends, even when used, and the packs with something left. */
    async validCredits(walletId: number, now: Date): Promise<number> {
        const manager = await this.getEntityManager();
        const [row] = await manager.query("SELECT COALESCE(SUM(credits), 0) AS total FROM credit_lots WHERE wallet_id = ? AND source <> 'overage' " +
            "AND (expires_at IS NULL OR expires_at > ?) AND (remaining > 0 OR (source <> 'purchase' AND expires_at IS NOT NULL))", [walletId, now]);
        return Number(row.total);
    }

    async expiringBefore(walletId: number, until: Date): Promise<Array<{ credits: number; expiresAt: Date }>> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT expires_at, SUM(remaining) AS credits FROM credit_lots " +
            "WHERE wallet_id = ? AND remaining > 0 AND expires_at IS NOT NULL AND expires_at <= ? GROUP BY expires_at ORDER BY expires_at", [walletId, until]);
        return rows.map((row: any) => ({ credits: Number(row.credits), expiresAt: new Date(row.expires_at) }));
    }

    //*************************************** */
    //   Reservations
    //*************************************** */

    async insertReservation(manager: EntityManager, row: Pick<CreditReservation, "wallet_id" | "tenant_id" | "amount" | "purpose" | "run_id" | "expires_at">
                            & { user_id?: string | null; lot_source?: string | null; used_by_organization_id?: string | null }): Promise<CreditReservation> {
        const result = await manager.insert(CreditReservation, { ...row, status: "active" });
        return manager.findOneByOrFail(CreditReservation, { id: Number(result.identifiers[0].id) });
    }

    async findReservation(manager: EntityManager, id: number): Promise<CreditReservation | null> {
        return manager.findOne(CreditReservation, { where: { id } });
    }

    async lockReservation(manager: EntityManager, id: number): Promise<CreditReservation> {
        return manager.findOneOrFail(CreditReservation, { where: { id }, lock: { mode: "pessimistic_write" } });
    }

    async closeReservation(manager: EntityManager, id: number, status: "settled" | "released" | "expired", consumed: number): Promise<void> {
        await manager.query("UPDATE credit_reservations SET status = ?, consumed = ? WHERE id = ?", [status, consumed, id]);
    }

    /** The active reservations of a run of agents (its calls that never ended). */
    async activeReservationsOfRun(runId: string): Promise<number[]> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT id FROM credit_reservations WHERE run_id = ? AND status = 'active' ORDER BY id", [runId]);
        return rows.map((row: any) => Number(row.id));
    }

    /**
     * The credits a wallet consumed in the period that is running: since the credits of the
     * plan of this period were given (the last lot "grant"), or since the start of the month (UTC)
     * when the plan gives none. Only what the calls really used counts (rows "consume").
     */
    async spentInPeriod(walletId: number, now: Date = new Date()): Promise<number> {
        const manager = await this.getEntityManager();
        const grants = await manager.query("SELECT ledger_id FROM credit_lots WHERE wallet_id = ? AND source = 'grant' ORDER BY id DESC LIMIT 1", [walletId]);
        const rows = grants.length > 0
            ? await manager.query("SELECT COALESCE(-SUM(amount), 0) AS spent FROM credit_ledger WHERE wallet_id = ? AND type = 'consume' AND id > ?",
                [walletId, Number(grants[0].ledger_id)])
            : await manager.query("SELECT COALESCE(-SUM(amount), 0) AS spent FROM credit_ledger WHERE wallet_id = ? AND type = 'consume' AND created_date >= ?",
                [walletId, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))]);
        return Number(rows[0]?.spent ?? 0);
    }

    /** The active reservations that expired before [now] (every owner: the job). */
    async dueReservations(now: Date, limit: number): Promise<number[]> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT id FROM credit_reservations WHERE status = 'active' AND expires_at <= ? ORDER BY id LIMIT ?", [now, limit]);
        return rows.map((row: any) => Number(row.id));
    }

    //*************************************** */
    //   Rates
    //*************************************** */

    /**
     * The rate of [provider] / [model]: its own row, else the row of the provider with model "*",
     * else the one of the model with provider "*", else the default "*" / "*".
     */
    async rateFor(provider: string, model: string): Promise<CreditRate> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT input_per_million, output_per_million, cached_input_per_million FROM ai_credit_rates " +
            "WHERE is_deleted = 0 AND provider IN (?, '*') AND model IN (?, '*') ORDER BY provider = '*', model = '*' LIMIT 1", [provider, model]);
        if (rows.length === 0) {
            throw new CreditError("not_found", `There is no credit rate for ${provider}/${model} and no default rate ("*" / "*" in ai_credit_rates)`);
        }
        const row = rows[0];
        return {
            inputPerMillion: Number(row.input_per_million),
            outputPerMillion: Number(row.output_per_million),
            cachedInputPerMillion: row.cached_input_per_million === null ? null : Number(row.cached_input_per_million),
        };
    }
}
