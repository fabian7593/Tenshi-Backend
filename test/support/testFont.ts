/*
    A real TrueType font made in memory for the tests of the receipt PDF in Chinese and Japanese: no font file in the repository and
    nothing to download. Every character it is given has its own glyph (the same box for all of them), so a PDF made with it can be
    read back as text. It is not for people: production uses Noto Sans SC and Noto Sans JP.

        fs.writeFileSync('font.ttf', testFont('收据 Receipt 123'))
*/

const UNITS_PER_EM = 1000;

const u16 = (...values: number[]): Buffer => {
    const bytes = Buffer.alloc(values.length * 2);
    values.forEach((value, index) => bytes.writeUInt16BE(value & 0xffff, index * 2));
    return bytes;
};
const u32 = (...values: number[]): Buffer => {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => bytes.writeUInt32BE(value >>> 0, index * 4));
    return bytes;
};
const padded = (bytes: Buffer): Buffer => Buffer.concat([bytes, Buffer.alloc((4 - bytes.length % 4) % 4)]);

/** A box of 600 x 700 units: one contour of four points on the curve. */
const BOX = padded(Buffer.concat([
    u16(1, 100, 0, 700, 700, 3, 0), Buffer.from([1, 1, 1, 1]), u16(100, 600, 0, -600), u16(0, 0, 700, 0),
]));

function checksum(bytes: Buffer): number {
    let sum = 0;
    const whole = padded(bytes);
    for (let at = 0; at < whole.length; at += 4) sum = (sum + whole.readUInt32BE(at)) >>> 0;
    return sum;
}

/** The table cmap, format 12: one group per character, glyph 1 for the first one. */
function cmap(codes: number[]): Buffer {
    const groups = Buffer.concat(codes.map((code, index) => u32(code, code, index + 1)));
    return Buffer.concat([u16(0, 1, 3, 10), u32(12), u16(12, 0), u32(16 + groups.length, 0, codes.length), groups]);
}

/** The table name: the family, the style and the names a PDF asks for. */
function names(): Buffer {
    const records: Array<[number, string]> = [[1, 'Tenshi Test'], [2, 'Regular'], [4, 'Tenshi Test Regular'], [6, 'TenshiTest-Regular']];
    const texts = records.map(([, text]) => Buffer.from(text, 'utf16le').swap16());
    let offset = 0;
    const entries = records.map(([id], index) => {
        const entry = u16(3, 1, 0x409, id, texts[index].length, offset);
        offset += texts[index].length;
        return entry;
    });
    return Buffer.concat([u16(0, records.length, 6 + records.length * 12), ...entries, ...texts]);
}

/** The bytes of a font with a glyph for each character of [characters] (the repeated ones count once). */
export function testFont(characters: string): Buffer {
    const codes = [...new Set([...characters].map(character => character.codePointAt(0) as number))].sort((a, b) => a - b);
    const glyphs = codes.length + 1; // glyph 0 is the one of a character the font does not have
    const tables: Record<string, Buffer> = {
        'OS/2': Buffer.concat([u16(4, 800, 400, 5, 0, 650, 600, 0, 75, 650, 600, 0, 350, 50, 300, 0), Buffer.alloc(10), u32(0, 0, 0, 0), Buffer.from('TEST'),
            u16(0x40, codes[0], Math.min(codes[codes.length - 1], 0xffff), 800, -200, 0, 900, 300), u32(0, 0), u16(500, 700, 0, 32, 0)]),
        cmap: cmap(codes),
        glyf: Buffer.concat(Array.from({ length: glyphs }, () => BOX)),
        head: Buffer.concat([u32(0x00010000, 0x00010000, 0, 0x5f0f3cf5), u16(0, UNITS_PER_EM), Buffer.alloc(16), u16(0, 0, 800, 800, 0, 8, 2, 1, 0)]),
        hhea: Buffer.concat([u32(0x00010000), u16(900, -300, 0, 800, 100, 100, 700, 1, 0, 0, 0, 0, 0, 0, 0, glyphs)]),
        hmtx: Buffer.concat(Array.from({ length: glyphs }, () => u16(800, 100))),
        loca: u32(...Array.from({ length: glyphs + 1 }, (_, index) => index * BOX.length)),
        maxp: Buffer.concat([u32(0x00010000), u16(glyphs, 4, 1, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0)]),
        name: names(),
        post: u32(0x00030000, 0, 0, 0, 0, 0, 0, 0),
    };
    const tags = Object.keys(tables).sort();
    let offset = 12 + tags.length * 16;
    const directory: Buffer[] = [];
    const bodies: Buffer[] = [];
    for (const tag of tags) {
        const body = tables[tag];
        directory.push(Buffer.from(tag), u32(checksum(body), offset, body.length));
        bodies.push(padded(body));
        offset += padded(body).length;
    }
    const power = Math.floor(Math.log2(tags.length));
    return Buffer.concat([u32(0x00010000), u16(tags.length, 16 * 2 ** power, power, (tags.length - 2 ** power) * 16), ...directory, ...bodies]);
}

/** Every printable character of ASCII and Latin-1, for the texts a receipt does not translate (names, numbers, addresses). */
export const WESTERN_CHARACTERS = String.fromCharCode(...Array.from({ length: 0xff - 0x20 + 1 }, (_, index) => 0x20 + index).filter(code => code < 0x7f || code > 0x9f));
