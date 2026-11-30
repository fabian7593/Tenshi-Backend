import { GenericRepository } from "@TenshiJS/modules/index";
import { TwoFactorRecoveryCode } from "@TenshiJS/entity/TwoFactorRecoveryCode";
import { hashRecoveryCode } from "@TenshiJS/security/RecoveryCodes";

/** The recovery codes of 2FA (table two_factor_recovery_codes, only their hashes). */
export default class RecoveryCodeRepository extends GenericRepository {

    constructor() {
        super(TwoFactorRecoveryCode);
    }

    /** Replaces every code of [userId] with [codes] (stored as hashes). Use it inside a transaction. */
    async replaceForUser(userId: string, codes: string[]): Promise<void> {
        await this.ready();
        await this.getRepository().delete({ user_id: userId });
        const now = new Date();
        await this.getRepository().insert(codes.map(code => ({
            user_id: userId, code_hash: hashRecoveryCode(code), used_at: null, created_date: now,
        })));
    }

    /**
     * Uses one code of [userId]: true the first time, false when it does not exist or was used.
     * Atomic (one UPDATE with "used_at IS NULL"): two requests can never use the same code.
     */
    async useCode(userId: string, code: string): Promise<boolean> {
        await this.ready();
        const result = await this.getRepository().createQueryBuilder()
            .update(TwoFactorRecoveryCode)
            .set({ used_at: new Date() })
            .where("user_id = :userId AND code_hash = :hash AND used_at IS NULL", { userId, hash: hashRecoveryCode(code) })
            .execute();
        return Number(result.affected ?? 0) === 1;
    }

    /** How many codes of [userId] are still unused. */
    async countUnused(userId: string): Promise<number> {
        await this.ready();
        return this.getRepository().createQueryBuilder("c")
            .where("c.user_id = :userId AND c.used_at IS NULL", { userId })
            .getCount();
    }

    async deleteForUser(userId: string): Promise<void> {
        await this.ready();
        await this.getRepository().delete({ user_id: userId });
    }
}
