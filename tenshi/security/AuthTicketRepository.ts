import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { AuthTicket } from "tenshi/entity/AuthTicket";
import { randomToken, sha256Hex } from "tenshi/security/randomTokens";

/*
    Short-lived, single-use values of the login flows (table auth_tickets, see tenshi/entity/AuthTicket.ts).

        const { value } = await tickets.issue("oauth_exchange", 60, { userId });   // give `value` to the client
        const ticket = await tickets.consume("oauth_exchange", valueFromClient);   // null: expired, used, wrong kind

    - The value is random (256 bits) and only its SHA-256 is stored: a copy of the table is useless.
    - consume() marks it as used in one UPDATE with "used_at IS NULL" in the condition: when two
      requests (in two processes) try at the same time, the database lets only one of them win.
    - Times are computed here (JavaScript dates), never with NOW() of the database, so a different
      time zone between the app and the database server cannot make a ticket live longer.
*/

/** What each ticket is for. A value of one kind never works as another kind. */
export type AuthTicketKind = "oauth_state" | "oauth_exchange" | "oauth_link" | "two_factor_login" | "two_factor_enroll";

/** A valid ticket as the flows use it. */
export interface ValidTicket {
    kind: AuthTicketKind;
    userId: string | null;
    payload: Record<string, any>;
    attempts: number;
    expiresAt: Date;
}

/** A new ticket: [value] goes to the client (only once), [expiresAt] tells the client how long it lives. */
export interface IssuedTicket {
    value: string;
    expiresAt: Date;
}

function toValid(row: AuthTicket | null | undefined): ValidTicket | null {
    if (!row) return null;
    let payload: Record<string, any> = {};
    try {
        payload = row.payload ? JSON.parse(row.payload) : {};
    } catch {
        payload = {};
    }
    return {
        kind: row.kind as AuthTicketKind,
        userId: row.user_id ?? null,
        payload,
        attempts: Number(row.attempts ?? 0),
        expiresAt: new Date(row.expires_at),
    };
}

export class AuthTicketRepository extends GenericRepository {

    constructor() {
        super(AuthTicket);
    }

    /** Creates a ticket of [kind] that lives [ttlSeconds]. */
    async issue(kind: AuthTicketKind, ttlSeconds: number,
                options: { userId?: string | number | null; payload?: Record<string, unknown> | null } = {}): Promise<IssuedTicket> {
        const value = randomToken(32);
        const now = Date.now();
        const expiresAt = new Date(now + Math.max(1, ttlSeconds) * 1000);
        await this.add({
            token_hash: sha256Hex(value),
            kind,
            user_id: options.userId === undefined || options.userId === null ? null : String(options.userId),
            payload: options.payload ? JSON.stringify(options.payload) : null,
            attempts: 0,
            expires_at: expiresAt,
            used_at: null,
            created_date: new Date(now),
        });
        return { value, expiresAt };
    }

    /** The ticket of [value] when it is of [kind], not used and not expired (it is NOT used by this). */
    async findValid(kind: AuthTicketKind, value: unknown): Promise<ValidTicket | null> {
        if (typeof value !== "string" || value.trim() === "") return null;
        await this.ready();
        const row = await this.getRepository().createQueryBuilder("t")
            .where("t.token_hash = :hash AND t.kind = :kind AND t.used_at IS NULL AND t.expires_at > :now",
                   { hash: sha256Hex(value.trim()), kind, now: new Date() })
            .getOne();
        return toValid(row);
    }

    /**
     * Uses the ticket of [value]: returns it the first time, null when it is of another kind, was
     * already used, or expired. Atomic (safe with many processes).
     */
    async consume(kind: AuthTicketKind, value: unknown): Promise<ValidTicket | null> {
        if (typeof value !== "string" || value.trim() === "") return null;
        await this.ready();
        const hash = sha256Hex(value.trim());
        const now = new Date();
        const result = await this.getRepository().createQueryBuilder()
            .update(AuthTicket)
            .set({ used_at: now })
            .where("token_hash = :hash AND kind = :kind AND used_at IS NULL AND expires_at > :now", { hash, kind, now })
            .execute();
        if (Number(result.affected ?? 0) !== 1) {
            return null;
        }
        return toValid(await this.getRepository().findOne({ where: { token_hash: hash } }));
    }

    /**
     * One more wrong code for the ticket of [value]. When the count reaches [maxAttempts] the ticket
     * is burned (marked as used). Returns how many attempts are left (0 = burned).
     */
    async registerFailedAttempt(kind: AuthTicketKind, value: unknown, maxAttempts: number): Promise<number> {
        if (typeof value !== "string" || value.trim() === "") return 0;
        const manager = await this.getEntityManager();
        const hash = sha256Hex(value.trim());
        // used_at is computed before attempts changes (the assignments run left to right in MySQL/MariaDB)
        await manager.query(
            "UPDATE auth_tickets SET used_at = CASE WHEN attempts + 1 >= ? THEN ? ELSE NULL END, attempts = attempts + 1 " +
            "WHERE token_hash = ? AND kind = ? AND used_at IS NULL",
            [maxAttempts, new Date(), hash, kind]);
        const row = await this.getRepository().findOne({ where: { token_hash: hash } });
        if (!row || row.used_at) return 0;
        return Math.max(0, maxAttempts - Number(row.attempts ?? 0));
    }

    /** Deletes the tickets that expired before [before] (the job tenshi:purge-auth-tickets). */
    async purgeExpired(before: Date = new Date()): Promise<number> {
        const manager = await this.getEntityManager();
        const result = await manager.query("DELETE FROM auth_tickets WHERE expires_at < ? LIMIT 5000", [before]);
        return Number(result?.affectedRows ?? 0);
    }

    /** Deletes every ticket of a user (a deleted account, a 2FA that was turned off). */
    async deleteForUser(userId: string | number): Promise<void> {
        await this.ready();
        await this.getRepository().delete({ user_id: String(userId) });
    }
}
