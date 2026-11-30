import { randomBytes } from "crypto";
import { sha256Hex } from "tenshi/security/randomTokens";

/*
    Recovery codes of 2FA: "K7QF-M2XC-9HTR". Each one logs in once when the authenticator app is lost.

    12 characters from 31 (no 0/O, 1/I/L: easy to copy by hand) = about 59 random bits. Only the SHA-256 of
    the normalized code is stored. A fast hash is enough because the codes are random and long
    (passwords need bcrypt because people choose guessable ones).
*/

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 31 letters and digits, no look-alikes
const GROUPS = 3;
const GROUP_LENGTH = 4;

/** One new code, in groups of 4 ("K7QF-M2XC-9HTR"). */
export function generateRecoveryCode(): string {
    const groups: string[] = [];
    for (let g = 0; g < GROUPS; g++) {
        let group = "";
        // Rejection sampling: only bytes below a multiple of the alphabet size (no bias)
        while (group.length < GROUP_LENGTH) {
            for (const byte of randomBytes(GROUP_LENGTH * 2)) {
                if (byte < 248 && group.length < GROUP_LENGTH) {
                    group += ALPHABET[byte % ALPHABET.length];
                }
            }
        }
        groups.push(group);
    }
    return groups.join("-");
}

/** [count] new codes. */
export function generateRecoveryCodes(count: number): string[] {
    return Array.from({ length: Math.max(1, Math.floor(count)) }, () => generateRecoveryCode());
}

/** The code as it is compared: upper case, without spaces or dashes. */
export function normalizeRecoveryCode(code: string): string {
    return String(code ?? "").toUpperCase().replace(/[\s-]/g, "");
}

/** What is stored for a code. */
export function hashRecoveryCode(code: string): string {
    return sha256Hex(`tenshi-recovery:${normalizeRecoveryCode(code)}`);
}

/** Whether [code] looks like a recovery code (so a 6-digit TOTP code is never tried as one). */
export function looksLikeRecoveryCode(code: string): boolean {
    return normalizeRecoveryCode(code).length === GROUPS * GROUP_LENGTH;
}
