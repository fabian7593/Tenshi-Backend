import { config } from "@TenshiJS/index";
import { User } from "@TenshiJS/entity/User";
import { ConstTemplate } from "@TenshiJS/consts/Const";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import { sendAccountEmail } from "@TenshiJS/builtin/auth/services/SecurityEmails";

/*
    The lock of an account after too many failed attempts (SERVER.FAIL_LOGIN_MAX_NUMBER), shared by the
    password login and the second step of 2FA: a wrong password and a wrong 2FA code count the same,
    so knowing the password does not give unlimited tries at the codes.

    The account unlocks by itself after SERVER.FAIL_LOGIN_LOCK_MINUTES (0 = only the recover_user link
    unlocks it). The counter starts again only after a complete login (see SessionService).
*/

export interface LockState {
    locked: boolean;
    /** Seconds until it unlocks (for the Retry-After header), null when it does not unlock by itself */
    retryAfterSeconds: number | null;
}

export class AccountLock {
    constructor(private readonly users: UserRepository = new UserRepository()) {}

    private maxFails(): number {
        return Number(config.SERVER.FAIL_LOGIN_MAX_NUMBER) || 3;
    }

    private lockMinutes(): number {
        return Number(config.SERVER.FAIL_LOGIN_LOCK_MINUTES) || 0;
    }

    /**
     * Whether the account is locked now. An expired lock is cleared here (the counter starts again).
     * Accounts of 1.x that reached the limit without a lock get one now.
     */
    async check(user: User): Promise<LockState> {
        const now = Date.now();
        const lockedUntil = user.locked_until ? new Date(user.locked_until).getTime() : null;

        if (lockedUntil !== null && lockedUntil > now) {
            return { locked: true, retryAfterSeconds: Math.max(1, Math.ceil((lockedUntil - now) / 1000)) };
        }
        if ((user.fail_login_number ?? 0) < this.maxFails()) {
            return { locked: false, retryAfterSeconds: null };
        }
        if (lockedUntil !== null) {
            // The lock expired: unlock and count again
            await this.users.update(user.id, { fail_login_number: 0, locked_until: null }, false);
            user.fail_login_number = 0;
            user.locked_until = null;
            return { locked: false, retryAfterSeconds: null };
        }
        if (this.lockMinutes() > 0) {
            await this.users.update(user.id, { locked_until: new Date(now + this.lockMinutes() * 60_000) }, false);
            return { locked: true, retryAfterSeconds: this.lockMinutes() * 60 };
        }
        // FAIL_LOGIN_LOCK_MINUTES = 0: locked until the account is recovered (recover_user link)
        return { locked: true, retryAfterSeconds: null };
    }

    /** One more failed attempt (atomic: right with several processes). The last one allowed locks the account. */
    async registerFailure(userId: string): Promise<void> {
        await this.users.ready();
        const repository = this.users.getRepository();

        await repository.createQueryBuilder().update()
            .set({ fail_login_number: () => "fail_login_number + 1" } as any)
            .where("id = :id", { id: userId })
            .execute();

        const current = await repository.findOne({ where: { id: userId }, select: ["id", "fail_login_number", "email", "first_name", "last_name", "language"] });
        if (current && current.fail_login_number >= this.maxFails() && this.lockMinutes() > 0) {
            await this.users.update(userId, { locked_until: new Date(Date.now() + this.lockMinutes() * 60_000) }, false);
        }
        // The attempt that reaches the limit locks the account: the user hears about it once (the next attempts do not repeat it)
        if (current && current.fail_login_number === this.maxFails()) {
            await sendAccountEmail(current, ConstTemplate.ACCOUNT_LOCKED_EMAIL, { minutes: String(this.lockMinutes()) });
        }
    }
}
