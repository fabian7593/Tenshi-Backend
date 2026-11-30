import { JsonSchema, validateJsonSchema } from "tenshi/ai/json/JsonSchema";
import { extractJson } from "tenshi/ai/json/extractJson";
import { cosineSimilarity, wordsOf } from "tenshi/ai/rag/Retrieval";

/*
    The metrics of one case of an eval. Each gives a score from 0 to 1, or null when the case
    has nothing to compare (no expected value): a null is not counted. The dataset-level ones (the mean
    and its interval, the AUC) are in EvalRunner.ts with Statistics.ts.
*/

/** The JSON of an answer (null when it is not JSON). */
export function jsonOf(text: string): unknown {
    try {
        return extractJson(text);
    } catch {
        return null;
    }
}

/** The value at a dotted path of an object ("result.score"); undefined when it is not there. */
export function fieldOf(value: unknown, field: string | null | undefined): unknown {
    if (!field) return value;
    let current: unknown = value;
    for (const part of field.split(".")) {
        if (current === null || typeof current !== "object") return undefined;
        current = (current as Record<string, unknown>)[part];
    }
    return current;
}

/** The expected value of a case for a metric with [field] (an object expected gives its field). */
export function expectedOf(expected: unknown, field: string | null | undefined): unknown {
    if (!field || expected === null || expected === undefined || typeof expected !== "object" || Array.isArray(expected)) return expected;
    return (expected as Record<string, unknown>)[field];
}

/** JSON with the keys of every object in order (two objects with the same fields give the same text). */
function canonicalJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
    if (value !== null && typeof value === "object") {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as any)[key])}`).join(",")}}`;
    }
    return JSON.stringify(value ?? null);
}

/** A value as a comparable text: JSON for objects, spaces collapsed, lower case unless [caseSensitive]. */
function comparable(value: unknown, caseSensitive: boolean): string {
    const text = typeof value === "string" ? value : canonicalJson(value);
    const collapsed = text.replace(/\s+/g, " ").trim();
    return caseSensitive ? collapsed : collapsed.toLowerCase();
}

/** 1 when [actual] is [expected] (spaces and, by default, capitals aside), else 0. An expected null means "null". */
export function exactMatch(actual: unknown, expected: unknown, caseSensitive: boolean = false): number | null {
    if (expected === undefined) return null;
    if (actual === undefined) return 0;
    return comparable(actual, caseSensitive) === comparable(expected, caseSensitive) ? 1 : 0;
}

/**
 * The part of the expected texts that [actual] contains (one text, or a list). With [all], 1 only when
 * every one is there.
 */
export function containsScore(actual: unknown, expected: unknown, options: { caseSensitive?: boolean; all?: boolean } = {}): number | null {
    const wanted = (Array.isArray(expected) ? expected : [expected]).filter(item => item !== null && item !== undefined && String(item) !== "");
    if (wanted.length === 0) return null;
    const text = comparable(actual ?? "", options.caseSensitive === true);
    const found = wanted.filter(item => text.includes(comparable(item, options.caseSensitive === true))).length;
    return options.all ? (found === wanted.length ? 1 : 0) : found / wanted.length;
}

/** 1 when the answer is JSON that follows [schema], else 0. */
export function schemaScore(text: string, schema: JsonSchema | null): number | null {
    if (schema === null) return null;
    const value = jsonOf(text);
    if (value === null) return 0;
    return validateJsonSchema(value, schema).length === 0 ? 1 : 0;
}

/** The cosine of the counts of the words of two texts (0..1): the similarity without embeddings. */
export function wordSimilarity(a: string, b: string): number {
    const count = (text: string) => {
        const counts = new Map<string, number>();
        for (const word of wordsOf(text)) counts.set(word, (counts.get(word) ?? 0) + 1);
        return counts;
    };
    const first = count(a);
    const second = count(b);
    const words = [...new Set([...first.keys(), ...second.keys()])];
    if (words.length === 0) return a.trim() === b.trim() ? 1 : 0;
    return Math.max(0, cosineSimilarity(words.map(word => first.get(word) ?? 0), words.map(word => second.get(word) ?? 0)));
}

/** The similarity of two texts with vectors (embeddings), from 0 to 1 (a negative cosine is 0). */
export function vectorSimilarity(a: number[], b: number[]): number {
    return Math.max(0, Math.min(1, cosineSimilarity(a, b)));
}

/** A ranked list of an answer: a JSON list, or a field that holds one, or one item per line. */
export function rankingOf(text: string, field: string | null | undefined): string[] {
    const value = fieldOf(jsonOf(text), field);
    if (Array.isArray(value)) return value.map(item => (typeof item === "string" ? item : JSON.stringify(item)));
    return text.split(/\r?\n/).map(line => line.replace(/^\s*(?:\d+[.)]|[-*])\s*/, "").trim()).filter(line => line !== "");
}

/** The part of the first [k] items of [ranking] that are in [relevant] (capitals aside). */
export function precisionAtK(ranking: string[], relevant: unknown, k: number): number | null {
    if (!Array.isArray(relevant) || relevant.length === 0) return null;
    const wanted = new Set(relevant.map(item => String(item).trim().toLowerCase()));
    const top = ranking.slice(0, k);
    return top.filter(item => wanted.has(item.trim().toLowerCase())).length / k;
}

/** A yes/no expected (true, false, 1, 0, "yes", "no"), or null. */
export function labelOf(value: unknown): boolean | null {
    if (typeof value === "boolean") return value;
    if (value === 1 || value === 0) return value === 1;
    if (typeof value === "string" && /^(?:yes|no|true|false|1|0)$/i.test(value.trim())) return /^(?:yes|true|1)$/i.test(value.trim());
    return null;
}

/** A number of an answer (a field of its JSON, or the answer itself), or null. */
export function scoreOf(text: string, field: string | null | undefined): number | null {
    const value = fieldOf(jsonOf(text), field) ?? (field ? undefined : text);
    const number = typeof value === "number" ? value : Number(String(value ?? "").trim());
    return value !== undefined && value !== null && String(value).trim() !== "" && Number.isFinite(number) ? number : null;
}
