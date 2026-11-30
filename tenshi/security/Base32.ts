/*
    Base32 (RFC 4648, alphabet A-Z 2-7): the form authenticator apps use for TOTP secrets
    ("JBSWY3DPEHPK3PXP"). Written here because it is small and the only use is 2FA (no dependency).
*/

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Bytes to Base32 text, without "=" padding (the otpauth URI form). */
export function base32Encode(bytes: Buffer): string {
    let bits = 0;
    let value = 0;
    let output = "";
    for (const byte of bytes) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            output += ALPHABET[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) {
        output += ALPHABET[(value << (5 - bits)) & 31];
    }
    return output;
}

/**
 * Base32 text to bytes. Spaces, dashes, "=" padding and lower case are accepted (people copy the
 * secret by hand). Throws on any other character.
 */
export function base32Decode(text: string): Buffer {
    const clean = String(text ?? "").toUpperCase().replace(/[\s=-]/g, "");
    let bits = 0;
    let value = 0;
    const bytes: number[] = [];
    for (const char of clean) {
        const index = ALPHABET.indexOf(char);
        if (index === -1) {
            throw new Error(`Invalid Base32 character "${char}" (only A-Z and 2-7)`);
        }
        value = (value << 5) | index;
        bits += 5;
        if (bits >= 8) {
            bytes.push((value >>> (bits - 8)) & 255);
            bits -= 8;
        }
    }
    return Buffer.from(bytes);
}
