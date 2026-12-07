import { IsNull } from "typeorm";
import { GenericRepository } from "@TenshiJS/modules/index";
import { Consent } from "@TenshiJS/entity/Consent";

/** A consent as the API receives it. */
export interface ConsentInput {
    type: string;
    version: string;
}

/**
 * The consents of the users (table consents). A consent is never edited: granting adds a row,
 * revoking sets revoked_at, so the table keeps the whole history.
 */
export default class ConsentRepository extends GenericRepository {

    constructor() {
        super(Consent);
    }

    /**
     * Grants [consent] to [userId]. When the same type and version is already granted (not revoked)
     * that row is returned and nothing is added (granting twice is harmless).
     */
    async grant(userId: string, consent: ConsentInput, ipAddress: string | null): Promise<Consent> {
        await this.ready();
        const active = await this.getRepository().findOne({
            where: { user_id: userId, type: consent.type, version: consent.version, revoked_at: IsNull() },
        });
        if (active) {
            return active;
        }
        return this.add({
            user_id: userId,
            type: consent.type,
            version: consent.version,
            granted_at: new Date(),
            revoked_at: null,
            ip_address: ipAddress ? ipAddress.slice(0, 45) : null,
        });
    }

    /** Revokes every active consent of [type] of [userId]. Returns how many were revoked. */
    async revoke(userId: string, type: string): Promise<number> {
        await this.ready();
        const result = await this.getRepository().createQueryBuilder()
            .update(Consent)
            .set({ revoked_at: new Date() })
            .where("user_id = :userId AND type = :type AND revoked_at IS NULL", { userId, type })
            .execute();
        return Number(result.affected ?? 0);
    }

    /** Every consent of [userId], the newest first (the history). */
    async listForUser(userId: string): Promise<Consent[]> {
        await this.ready();
        return this.getRepository().find({ where: { user_id: userId }, order: { granted_at: "DESC", id: "DESC" } });
    }

    /** The consents of [userId] that were not revoked (what the account has accepted today), in any order. */
    async activeForUser(userId: string): Promise<Consent[]> {
        await this.ready();
        return this.getRepository().find({ where: { user_id: userId, revoked_at: IsNull() } });
    }

    async deleteForUser(userId: string): Promise<void> {
        await this.ready();
        await this.getRepository().delete({ user_id: userId });
    }
}
