import { config } from "@TenshiJS/index";
import { User } from "@TenshiJS/entity/User";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import RecoveryCodeRepository from "@TenshiJS/builtin/auth/repositories/RecoveryCodeRepository";
import { SecretBox, SecretBoxError } from "@TenshiJS/security/SecretBox";
import { base32Encode } from "@TenshiJS/security/Base32";
import { generateTotpSecret, otpauthUri, verifyTotp } from "@TenshiJS/security/Totp";
import { generateRecoveryCodes, looksLikeRecoveryCode } from "@TenshiJS/security/RecoveryCodes";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { eventBus } from "@TenshiJS/events/EventBus";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { ConstTemplate } from "@TenshiJS/consts/Const";
import { sendAccountEmail } from "@TenshiJS/builtin/auth/services/SecurityEmails";

/*
    Two-factor authentication with TOTP codes (authenticator apps).

      1. startSetup(user)          a new secret, stored encrypted and NOT active yet; returns the
                                   otpauth:// URI (the front end draws the QR code)
      2. confirmSetup(user, code)  the first right code turns 2FA on and returns 10 recovery codes
                                   (stored as hashes; shown only this once)
      3. verifyCode(user, code)    at every login: a code of the app (±1 step of 30 s, never the same
                                   code twice) or an unused recovery code (used up)
      4. disable(user)             turns it off (the controller checks the password and a code first)

    The secret is encrypted with AES-256-GCM (TWO_FACTOR.ENCRYPTION_KEY) and bound to the user, so a
    copy of the users table does not give the secrets.
*/

export type TwoFactorErrorCode = "not_configured" | "already_enabled" | "not_started" | "not_enabled" | "invalid_code" | "required_by_role";

/** A 2FA operation that cannot be done; [code] tells the controller which answer to give. */
export class TwoFactorError extends RuleError<TwoFactorErrorCode> {}

/** What the encryption of a secret is bound to: the secret of one user never decrypts for another. */
function secretContext(userId: string): string {
    return `tenshi:two_factor:${userId}`;
}

/** What startSetup returns to the client. */
export interface TwoFactorSetup {
    otpauth_uri: string;
    /** The same secret in Base32, for people who type it instead of scanning the QR code */
    secret: string;
    issuer: string;
    account: string;
}

export class TwoFactorService {

    constructor(private readonly users: UserRepository = new UserRepository(),
                private readonly recoveryCodes: RecoveryCodeRepository = new RecoveryCodeRepository()) {}

    /** Whether the server can use 2FA (TWO_FACTOR.ENCRYPTION_KEY is set). */
    static isConfigured(): boolean {
        return String(config.TWO_FACTOR?.ENCRYPTION_KEY ?? "").trim() !== "";
    }

    /** Whether the role [roleCode] must use 2FA (TWO_FACTOR.REQUIRED_ROLES). */
    static requiredForRole(roleCode: string | null | undefined): boolean {
        return roleCode !== null && roleCode !== undefined && (config.TWO_FACTOR?.REQUIRED_ROLES ?? []).includes(roleCode);
    }

    private box(): SecretBox {
        if (!TwoFactorService.isConfigured()) {
            throw new TwoFactorError("not_configured", "TWO_FACTOR.ENCRYPTION_KEY is empty: set it (TENSHI_TWO_FACTOR_ENCRYPTION_KEY) to use 2FA");
        }
        return new SecretBox(config.TWO_FACTOR.ENCRYPTION_KEY);
    }

    private issuer(): string {
        return String(config.TWO_FACTOR?.ISSUER ?? "").trim() || String(config.COMPANY?.NAME ?? "").trim() || "Tenshi";
    }

    private secretOf(user: User): Buffer {
        try {
            return this.box().decrypt(String(user.two_factor_secret ?? ""), secretContext(String(user.id)));
        } catch (error) {
            if (error instanceof SecretBoxError) {
                throw new TwoFactorError("not_configured",
                    "The 2FA secret of this user cannot be decrypted (did TWO_FACTOR.ENCRYPTION_KEY change?): " +
                    "the user must set up 2FA again after an administrator turns it off");
            }
            throw error;
        }
    }

    /** Step 1: a new secret for [user], stored encrypted and not active until confirmSetup(). */
    async startSetup(user: User): Promise<TwoFactorSetup> {
        if (user.two_factor_enabled) {
            throw new TwoFactorError("already_enabled", "2FA is already on for this user");
        }
        const secret = generateTotpSecret();
        await this.users.update(user.id, {
            two_factor_secret: this.box().encrypt(secret, secretContext(String(user.id))),
            two_factor_type: "TOTP",
            two_factor_enabled: false,
            two_factor_last_step: null,
        }, false);
        const issuer = this.issuer();
        return { otpauth_uri: otpauthUri({ issuer, account: user.email, secret }), secret: base32Encode(secret), issuer, account: user.email };
    }

    /**
     * Step 2: the first right code of the app turns 2FA on. Returns the recovery codes (in clear,
     * only now: the database keeps their hashes).
     */
    async confirmSetup(user: User, code: unknown, context: EventContext): Promise<string[]> {
        if (user.two_factor_enabled) {
            throw new TwoFactorError("already_enabled", "2FA is already on for this user");
        }
        if (!user.two_factor_secret) {
            throw new TwoFactorError("not_started", "There is no 2FA setup to confirm: call POST /auth/2fa/setup first");
        }
        const step = verifyTotp(this.secretOf(user), String(code ?? ""), { window: 1, lastUsedStep: user.two_factor_last_step });
        if (step === null) {
            throw new TwoFactorError("invalid_code", "The code does not match the secret of the setup");
        }

        const codes = generateRecoveryCodes(config.TWO_FACTOR.RECOVERY_CODES);
        // Both writes or none: 2FA is never on without its recovery codes
        await withTransaction(async (manager) => {
            await this.users.withManager(manager).update(user.id, {
                two_factor_enabled: true, two_factor_type: "TOTP", two_factor_last_step: step,
            }, false);
            await this.recoveryCodes.withManager(manager).replaceForUser(String(user.id), codes);
        });
        user.two_factor_enabled = true;
        user.two_factor_last_step = step;
        await eventBus.publish("user.two_factor_enabled", { userId: String(user.id), context });
        await sendAccountEmail(user, ConstTemplate.TWO_FACTOR_ENABLED_EMAIL);
        return codes;
    }

    /**
     * Checks a code of a user with 2FA on: a code of the app (a code already used is refused) or an
     * unused recovery code (it is used up now). Never throws for a wrong code: false.
     */
    async verifyCode(user: User, code: unknown): Promise<boolean> {
        if (!user.two_factor_enabled || !user.two_factor_secret || typeof code !== "string" || code.trim() === "") {
            return false;
        }
        if (looksLikeRecoveryCode(code)) {
            return this.recoveryCodes.useCode(String(user.id), code);
        }
        const step = verifyTotp(this.secretOf(user), code, { window: 1, lastUsedStep: user.two_factor_last_step });
        if (step === null) {
            return false;
        }
        return this.claimStep(String(user.id), step);
    }

    /**
     * Records [step] as the last one used, only when it is newer than the stored one. Atomic: when two
     * requests send the same code at the same time, only one of them is accepted.
     */
    private async claimStep(userId: string, step: number): Promise<boolean> {
        await this.users.ready();
        const result = await this.users.getRepository().createQueryBuilder()
            .update(User)
            .set({ two_factor_last_step: step })
            .where("id = :userId AND (two_factor_last_step IS NULL OR two_factor_last_step < :step)", { userId, step })
            .execute();
        return Number(result.affected ?? 0) === 1;
    }

    /** Turns 2FA off: the secret and the recovery codes are removed. */
    async disable(user: User, context: EventContext): Promise<void> {
        if (TwoFactorService.requiredForRole(user.role_code)) {
            throw new TwoFactorError("required_by_role", "The role of this user requires 2FA (TWO_FACTOR.REQUIRED_ROLES)");
        }
        if (!user.two_factor_enabled) {
            throw new TwoFactorError("not_enabled", "2FA is not on for this user");
        }
        await withTransaction(async (manager) => {
            await this.users.withManager(manager).update(user.id, {
                two_factor_enabled: false, two_factor_secret: null, two_factor_type: null, two_factor_last_step: null,
            }, false);
            await this.recoveryCodes.withManager(manager).deleteForUser(String(user.id));
        });
        user.two_factor_enabled = false;
        await eventBus.publish("user.two_factor_disabled", { userId: String(user.id), context });
        await sendAccountEmail(user, ConstTemplate.TWO_FACTOR_DISABLED_EMAIL);
    }
}
