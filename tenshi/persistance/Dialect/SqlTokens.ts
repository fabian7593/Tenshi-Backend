/*
    Reads a SQL statement written in the dialect of Tenshi (MySQL/MariaDB) as a list of tokens, so the
    translator never touches the text inside a string and never confuses a name with a word of SQL.
*/

/** word = a bare word, name = a `quoted` name, text = 'a string', number, value = a ?, sign = an operator or punctuation. */
export type SqlTokenKind = "word" | "name" | "text" | "number" | "value" | "sign";

export interface SqlToken {
    kind: SqlTokenKind;
    /** The word, the name without its quotes, the string without its quotes and escapes, the sign... */
    text: string;
    /** The word in upper case, to compare it (empty for the other kinds). */
    upper: string;
    /** For a value (?): its position in the list of parameters. */
    index?: number;
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "0": "\0", b: "\b", Z: "\x1a" };
const SIGNS = ["<=>", "->>", "->", "<=", ">=", "<>", "!=", "||", "&&", ":=", "<<", ">>"];

/** The statement is already written for another engine ("name", $1, @1, [name]): the SQL that TypeORM builds. */
export class NativeSqlError extends Error {}

/** The tokens of [sql]. Throws NativeSqlError when it is SQL of PostgreSQL or SQL Server. */
export function readTokens(sql: string): SqlToken[] {
    const tokens: SqlToken[] = [];
    let at = 0;
    let values = 0;
    const push = (kind: SqlTokenKind, text: string, index?: number): void => {
        tokens.push({ kind, text, upper: kind === "word" ? text.toUpperCase() : "", index });
    };
    while (at < sql.length) {
        const char = sql[at];
        if (/\s/.test(char)) { at++; continue; }
        if (char === "#" || (char === "-" && sql[at + 1] === "-" && /\s|$/.test(sql[at + 2] ?? ""))) {
            while (at < sql.length && sql[at] !== "\n") at++;
            continue;
        }
        if (char === "/" && sql[at + 1] === "*") {
            const end = sql.indexOf("*/", at + 2);
            at = end === -1 ? sql.length : end + 2;
            continue;
        }
        if (char === "'") {
            let text = "";
            at++;
            for (;;) {
                if (at >= sql.length) throw new Error("A text of the SQL statement is not closed");
                if (sql[at] === "\\") {
                    const next = sql[at + 1] ?? "";
                    // \% and \_ keep their bar: LIKE needs it
                    text += next === "%" || next === "_" ? "\\" + next : ESCAPES[next] ?? next;
                    at += 2;
                } else if (sql[at] === "'" && sql[at + 1] === "'") { text += "'"; at += 2; }
                else if (sql[at] === "'") { at++; break; }
                else text += sql[at++];
            }
            push("text", text);
            continue;
        }
        if (char === "`") {
            const end = sql.indexOf("`", at + 1);
            push("name", sql.slice(at + 1, end));
            at = end + 1;
            continue;
        }
        // With a `name` before it, "a text" is one, as MySQL reads it; without it, it is a name of another engine
        if (char === "\"" && tokens.some(token => token.kind === "name")) {
            const end = sql.indexOf("\"", at + 1);
            push("text", sql.slice(at + 1, end));
            at = end + 1;
            continue;
        }
        if (char === "\"" || char === "[" || (char === "$" && /\d/.test(sql[at + 1] ?? "")) || char === "@" || (char === ":" && sql[at + 1] === ":")) {
            throw new NativeSqlError();
        }
        if (char === "?") { push("value", "?", values++); at++; continue; }
        const number = /^(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?/.exec(sql.slice(at, at + 40));
        if (number) { push("number", number[0]); at += number[0].length; continue; }
        const word = /^[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*/.exec(sql.slice(at, at + 130));
        if (word) { push("word", word[0]); at += word[0].length; continue; }
        const sign = SIGNS.find(item => sql.startsWith(item, at)) ?? char;
        push("sign", sign);
        at += sign.length;
    }
    if (tokens[tokens.length - 1]?.text === ";" ) tokens.pop();
    return tokens;
}

export const isSign = (token: SqlToken | undefined, sign: string): boolean => token?.kind === "sign" && token.text === sign;
export const isWord = (token: SqlToken | undefined, ...words: string[]): boolean => token?.kind === "word" && words.includes(token.upper);
export const isName = (token: SqlToken | undefined): boolean => token?.kind === "name" || token?.kind === "word";

/** The position of the ")" that closes the "(" of [open]. */
export function closingOf(tokens: SqlToken[], open: number): number {
    let depth = 0;
    for (let at = open; at < tokens.length; at++) {
        if (isSign(tokens[at], "(")) depth++;
        else if (isSign(tokens[at], ")") && --depth === 0) return at;
    }
    throw new Error("A parenthesis of the SQL statement is not closed");
}

/** Splits [tokens] by the commas that are not inside a parenthesis. */
export function splitByComma(tokens: SqlToken[]): SqlToken[][] {
    const parts: SqlToken[][] = [];
    let depth = 0;
    let current: SqlToken[] = [];
    for (const token of tokens) {
        if (isSign(token, "(")) depth++;
        if (isSign(token, ")")) depth--;
        if (depth === 0 && isSign(token, ",")) { parts.push(current); current = []; }
        else current.push(token);
    }
    if (current.length > 0 || parts.length > 0) parts.push(current);
    return parts;
}

/** The first position from [from] where the words [words] come one after another outside every parenthesis; -1 when they do not. */
export function findWords(tokens: SqlToken[], words: string[], from = 0): number {
    let depth = 0;
    let cases = 0;
    for (let at = from; at < tokens.length; at++) {
        const token = tokens[at];
        if (isSign(token, "(")) depth++;
        else if (isSign(token, ")")) depth--;
        else if (depth === 0) {
            if (isWord(token, "CASE")) cases++;
            if (cases === 0 && words.every((word, offset) => isWord(tokens[at + offset], word)) && !isSign(tokens[at - 1], ".")) return at;
            if (isWord(token, "END") && cases > 0) cases--;
        }
    }
    return -1;
}

export const wordToken = (text: string): SqlToken => ({ kind: "word", text, upper: text.toUpperCase() });
export const signToken = (text: string): SqlToken => ({ kind: "sign", text, upper: "" });
export const nameToken = (text: string): SqlToken => ({ kind: "name", text, upper: "" });
/** [tokens] between parentheses. */
export const grouped = (tokens: SqlToken[]): SqlToken[] => [signToken("("), ...tokens, signToken(")")];
