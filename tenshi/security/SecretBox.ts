import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";

/*
    Encrypts small secrets before they are stored (the TOTP secrets of 2FA), with AES-256-GCM.

        const box = new SecretBox(config.TWO_FACTOR.ENCRYPTION_KEY);
        const stored = box.encrypt(secretBytes, `two_factor:${userId}`);   // "v1.<iv>.<tag>.<data>"
        const secret = box.decrypt(stored, `two_factor:${userId}`);

    - GCM encrypts and authenticates: a stored value that was changed fails to decrypt (it is never
      silently wrong).
    - A new random IV (12 bytes) for each value: the same secret encrypted twice looks different.
    - The "context" (associated data) binds a value to its owner: the secret of one user copied to
      another user's row does not decrypt.
    - The key of the configuration can be any long random text: it becomes the 256-bit AES key with
      SHA-256. Use at least 32 random characters (the production guard checks it).
*/

const VERSION = "v1";
const IV_BYTES = 12;

/** The key is missing, or a stored value cannot be decrypted (wrong key, changed value, wrong owner). */
export class SecretBoxError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SecretBoxError";
    }
}

export class SecretBox {
    private readonly key: Buffer;

    constructor(keyText: string) {
        if (typeof keyText !== "string" || keyText.trim() === "") {
            throw new SecretBoxError("The encryption key is empty: set TWO_FACTOR.ENCRYPTION_KEY (TENSHI_TWO_FACTOR_ENCRYPTION_KEY)");
        }
        this.key = createHash("sha256").update(keyText, "utf8").digest();
    }

    /** Encrypts [plain] for [context]. The result is text, safe for a varchar column. */
    encrypt(plain: Buffer, context: string): string {
        const iv = randomBytes(IV_BYTES);
        const cipher = createCipheriv("aes-256-gcm", this.key, iv);
        cipher.setAAD(Buffer.from(context, "utf8"));
        const data = Buffer.concat([cipher.update(plain), cipher.final()]);
        const tag = cipher.getAuthTag();
        return [VERSION, iv.toString("base64url"), tag.toString("base64url"), data.toString("base64url")].join(".");
    }

    /** Decrypts a value of encrypt() for the same [context]. Throws SecretBoxError when it cannot. */
    decrypt(stored: string, context: string): Buffer {
        const parts = String(stored ?? "").split(".");
        if (parts.length !== 4 || parts[0] !== VERSION) {
            throw new SecretBoxError("The stored secret has an unknown format");
        }
        try {
            const [, ivText, tagText, dataText] = parts;
            const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(ivText, "base64url"));
            decipher.setAAD(Buffer.from(context, "utf8"));
            decipher.setAuthTag(Buffer.from(tagText, "base64url"));
            return Buffer.concat([decipher.update(Buffer.from(dataText, "base64url")), decipher.final()]);
        } catch {
            // Never the details: they do not help the client and could help an attacker
            throw new SecretBoxError("The stored secret cannot be decrypted (another key, a changed value or another owner)");
        }
    }
}
