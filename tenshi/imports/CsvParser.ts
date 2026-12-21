import { CsvDecoder, delimiterOf } from "tenshi/imports/CsvText";

/*
    A streaming CSV reader (RFC 4180): the file is fed in pieces and a record is returned as soon as
    it is complete, so a file of any size is read with the memory of one record.

        const parser = new CsvParser();
        for (const record of parser.push(text)) ...      // [{ line: 2, fields: ["ana", "a@x.com"] }]
        for (const record of parser.finish()) ...        // the last record, when the file has no final newline

    Handles quoted fields ("a,b"), doubled quotes ("say ""hi"""), line breaks inside quotes, CRLF, LF
    and CR line ends, a BOM at the start, and skips blank lines. A quote that never closes, or a record
    larger than [maxRecordChars], throws a CsvFormatError that says the line.
*/

export class CsvFormatError extends Error {
    constructor(message: string, readonly line: number) {
        super(`${message} (line ${line})`);
        this.name = "CsvFormatError";
    }
}

/** One record: the line where it starts (1 = the first line of the file) and its fields. */
export interface CsvRecord {
    line: number;
    fields: string[];
}

export interface CsvParserOptions {
    /** One character (default ",") */
    delimiter?: string;
    /** The most characters of one record (default 1,000,000): a file without line breaks is refused, not loaded */
    maxRecordChars?: number;
}

type State = "start" | "unquoted" | "quoted" | "quote-in-quoted";

export class CsvParser {
    private readonly delimiter: string;
    private readonly maxRecordChars: number;
    private state: State = "start";
    private field = "";
    private fields: string[] = [];
    private hadQuote = false;
    private recordChars = 0;
    private line = 1;
    private recordLine = 1;
    private skipLineFeed = false;
    private atFileStart = true;

    constructor(options: CsvParserOptions = {}) {
        const delimiter = options.delimiter ?? ",";
        if (delimiter.length !== 1 || delimiter === "\"" || delimiter === "\n" || delimiter === "\r") {
            throw new Error("The CSV delimiter must be one character that is not a quote or a line break");
        }
        this.delimiter = delimiter;
        this.maxRecordChars = options.maxRecordChars ?? 1_000_000;
    }

    /** Feeds [text]; returns the records that ended in it. */
    push(text: string): CsvRecord[] {
        const records: CsvRecord[] = [];
        let input = text;
        if (this.atFileStart && input.length > 0) {
            this.atFileStart = false;
            if (input.charCodeAt(0) === 0xfeff) input = input.slice(1);
        }
        for (const char of input) {
            this.feed(char, records);
        }
        return records;
    }

    /** The end of the file: the last record (if any); throws when a quote is still open. */
    finish(): CsvRecord[] {
        const records: CsvRecord[] = [];
        if (this.state === "quoted") {
            throw new CsvFormatError("A quoted field is never closed", this.recordLine);
        }
        if (this.state !== "start" || this.fields.length > 0) {
            this.endRecord(records);
        }
        return records;
    }

    private feed(char: string, records: CsvRecord[]): void {
        if (this.skipLineFeed) {
            this.skipLineFeed = false;
            if (char === "\n") return;
        }
        if (++this.recordChars > this.maxRecordChars) {
            throw new CsvFormatError("A record is too long", this.recordLine);
        }

        if (this.state === "quoted") {
            if (char === "\"") this.state = "quote-in-quoted";
            else this.addChar(char);
            return;
        }
        if (this.state === "quote-in-quoted") {
            if (char === "\"") {
                // A doubled quote is one quote of the text
                this.field += "\"";
                this.state = "quoted";
                return;
            }
            this.state = "unquoted";
        }

        if (char === this.delimiter) {
            this.endField();
        } else if (char === "\n" || char === "\r") {
            if (char === "\r") this.skipLineFeed = true;
            this.endRecord(records);
        } else if (char === "\"" && this.state === "start") {
            this.hadQuote = true;
            this.state = "quoted";
        } else {
            this.field += char;
            this.state = "unquoted";
        }
    }

    private addChar(char: string): void {
        if (char === "\n") this.line++;
        this.field += char;
    }

    private endField(): void {
        this.fields.push(this.field);
        this.field = "";
        this.hadQuote = false;
        this.state = "start";
    }

    private endRecord(records: CsvRecord[]): void {
        const blank = this.fields.length === 0 && this.field === "" && !this.hadQuote;
        if (!blank) {
            this.endField();
            records.push({ line: this.recordLine, fields: this.fields });
        }
        this.fields = [];
        this.field = "";
        this.hadQuote = false;
        this.state = "start";
        this.recordChars = 0;
        this.line++;
        this.recordLine = this.line;
    }
}

/** The most text read before the first line ends, to find what separates its columns */
const DELIMITER_SAMPLE = 64 * 1024;

/**
 * Reads a whole stream of bytes as records, together with the bytes read so far (for a progress bar) and what separates
 * the columns: the one of the options, or the one the first line of the file uses. The letters are UTF-8 or, when the
 * file is not, the ones a spreadsheet of Windows writes.
 */
export async function* readCsvRecords(stream: AsyncIterable<Buffer | string>, options: CsvParserOptions = {}): AsyncGenerator<{ record: CsvRecord; bytesRead: number; delimiter: string }> {
    const decoder = new CsvDecoder();
    let delimiter = options.delimiter ?? "";
    let parser = options.delimiter === undefined ? null : new CsvParser(options);
    let waiting = "";
    let bytesRead = 0;

    const feed = (text: string, ended: boolean): CsvRecord[] => {
        if (parser !== null) return parser.push(text);
        waiting += text;
        const found = delimiterOf(waiting, ended || waiting.length > DELIMITER_SAMPLE);
        if (found === null) return [];
        delimiter = found;
        parser = new CsvParser({ ...options, delimiter });
        const sample = waiting;
        waiting = "";
        return parser.push(sample);
    };

    for await (const chunk of stream) {
        const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        bytesRead += buffer.length;
        for (const record of feed(decoder.write(buffer), false)) yield { record, bytesRead, delimiter };
    }
    for (const record of feed(decoder.end(), true)) yield { record, bytesRead, delimiter };
    for (const record of parser!.finish()) yield { record, bytesRead, delimiter };
}
