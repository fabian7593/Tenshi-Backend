/*
    The type and the size in pixels of an image, read from its first bytes (no library: only what the logo of a company needs).
    The type comes from the bytes, never from the name or the Content-Type the client sent. PNG, JPEG and WebP only: SVG is not
    accepted (it can carry scripts) and GIF is not a logo format.
*/

export type ImageType = "png" | "jpeg" | "webp";

export interface ImageInfo {
    type: ImageType;
    width: number;
    height: number;
}

/** The Content-Type of each accepted type. */
export const IMAGE_CONTENT_TYPES: Readonly<Record<ImageType, string>> = Object.freeze({ png: "image/png", jpeg: "image/jpeg", webp: "image/webp" });

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngInfo(bytes: Buffer): ImageInfo | null {
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString("latin1", 12, 16) !== "IHDR") return null;
    return { type: "png", width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function jpegInfo(bytes: Buffer): ImageInfo | null {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    let offset = 2;
    while (offset + 4 <= bytes.length) {
        if (bytes[offset] !== 0xff) return null;
        const marker = bytes[offset + 1];
        if (marker === 0xff) { offset++; continue; }
        // Markers without a length: restart markers, SOI and TEM
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
        const length = bytes.readUInt16BE(offset + 2);
        // A "start of frame" (not DHT 0xC4, JPG 0xC8, DAC 0xCC) holds the size
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            if (offset + 9 > bytes.length) return null;
            return { type: "jpeg", height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
        }
        if (marker === 0xda || length < 2) return null;
        offset += 2 + length;
    }
    return null;
}

function webpInfo(bytes: Buffer): ImageInfo | null {
    if (bytes.length < 30 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP") return null;
    const chunk = bytes.toString("latin1", 12, 16);
    if (chunk === "VP8 ") {
        // Lossy: after the 3 bytes of the frame tag and the start code 9d 01 2a, two 14-bit sizes
        if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
        return { type: "webp", width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    }
    if (chunk === "VP8L") {
        // Lossless: signature 0x2f, then 14 bits of width - 1 and 14 bits of height - 1
        if (bytes[20] !== 0x2f) return null;
        const bits = bytes.readUInt32LE(21);
        return { type: "webp", width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X") {
        // Extended: width - 1 and height - 1 as 24-bit numbers
        return { type: "webp", width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
    }
    return null;
}

/** The type and size of the image in [bytes]; null when it is not a PNG, JPEG or WebP (or its header is broken). */
export function imageInfoOf(bytes: Buffer): ImageInfo | null {
    const info = pngInfo(bytes) ?? jpegInfo(bytes) ?? webpInfo(bytes);
    return info !== null && info.width > 0 && info.height > 0 ? info : null;
}
