import { isUtf8 } from "buffer";
import { StringDecoder } from "string_decoder";

/*
    The text of a CSV as people really make it. Excel saves "CSV" with the alphabet of Windows and, where the decimals
    go with a comma (most of Latin America and Europe), with semicolons between the columns: such a file must be read
    like any other, without asking anybody what an encoding or a delimiter is.
*/

/** The bytes at the end of [bytes] that start a letter of UTF-8 that is not complete yet (0 to 3). */
function openTail(bytes: Buffer): number {
    for (let back = 1; back <= Math.min(3, bytes.length); back++) {
        const byte = bytes[bytes.length - back];
        if ((byte & 0xc0) === 0x80) continue;
        const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
        return length > back ? back : 0;
    }
    return 0;
}

/**
 * Turns the pieces of a file into text: UTF-8, UTF-16 with its mark (the "Unicode text" of Excel), or the alphabet of
 * Windows (1252) from the first piece that is not UTF-8. A file that already showed a letter of UTF-8 stays in it.
 */
export class CsvDecoder {
    private pending: Buffer = Buffer.alloc(0);
    private mode: "unknown" | "utf8" | "utf16" | "windows" = "unknown";
    private utf8 = new StringDecoder("utf8");
    private other: InstanceType<typeof TextDecoder> | null = null;

    write(chunk: Buffer): string {
        if (this.mode === "utf8") return this.utf8.write(chunk);
        if (this.mode === "utf16" || this.mode === "windows") return this.other!.decode(chunk, { stream: true });

        const bytes = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
        if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return this.become("utf16", bytes);
        if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return this.become("utf8", bytes);
        const whole = bytes.subarray(0, bytes.length - openTail(bytes));
        if (!isUtf8(whole)) return this.become("windows", bytes);
        this.pending = Buffer.from(bytes.subarray(whole.length));
        const text = whole.toString("utf8");
        // The first letter that takes more than one byte settles it
        if (text.length !== whole.length) {
            const rest = this.pending;
            this.mode = "utf8";
            return text + this.utf8.write(rest);
        }
        return text;
    }

    end(): string {
        if (this.mode === "utf8") return this.utf8.end();
        if (this.mode === "unknown") return this.pending.length === 0 ? "" : new TextDecoder("windows-1252").decode(this.pending);
        return this.other!.decode();
    }

    private become(mode: "utf8" | "utf16" | "windows", bytes: Buffer): string {
        this.mode = mode;
        if (mode === "utf8") return this.utf8.write(bytes);
        this.other = new TextDecoder(mode === "utf16" ? "utf-16le" : "windows-1252");
        return this.other.decode(bytes, { stream: true });
    }
}

/** What may stand between two columns, the usual one first. */
const DELIMITERS = [",", ";", "\t", "|"];

/**
 * What separates the columns of a file, from its first line with something in it: the candidate that shows most outside
 * of quotes, a comma when there is none. `null` while that line has not ended (and [ended] is not true).
 */
export function delimiterOf(text: string, ended: boolean): string | null {
    const counts = new Map(DELIMITERS.map(delimiter => [delimiter, 0]));
    let quoted = false;
    let something = false;
    for (const char of text) {
        if (char === "\"") quoted = !quoted;
        else if (!quoted && (char === "\n" || char === "\r")) {
            if (something) return mostSeen(counts);
            continue;
        } else if (!quoted && counts.has(char)) counts.set(char, counts.get(char)! + 1);
        if (char !== "\uFEFF") something = true;
    }
    return ended ? mostSeen(counts) : null;
}

function mostSeen(counts: Map<string, number>): string {
    return [...counts].reduce((best, candidate) => (candidate[1] > best[1] ? candidate : best))[0];
}
