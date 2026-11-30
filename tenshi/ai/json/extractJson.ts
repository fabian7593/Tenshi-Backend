/*
    Reads the JSON a model wrote. Even when asked for "only JSON", models often wrap it in a
    ```json code fence or add a sentence before it: this finds the JSON value inside the text.
*/

/** An answer of the model that has no JSON in it. */
export class JsonExtractionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "JsonExtractionError";
    }
}

/**
 * The first JSON object or array of [text].
 * Order: the whole text; the content of a ``` fence; the first balanced {...} or [...].
 */
export function extractJson(text: string): unknown {
    const trimmed = String(text ?? "").trim();
    if (trimmed === "") {
        throw new JsonExtractionError("The answer is empty");
    }

    const direct = tryParse(trimmed);
    if (direct.ok) return direct.value;

    const fence = trimmed.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
    if (fence) {
        const fenced = tryParse(fence[1].trim());
        if (fenced.ok) return fenced.value;
    }

    const balanced = firstBalancedBlock(trimmed);
    if (balanced !== null) {
        const parsed = tryParse(balanced);
        if (parsed.ok) return parsed.value;
    }
    throw new JsonExtractionError("The answer has no valid JSON object");
}

function tryParse(text: string): { ok: true; value: unknown } | { ok: false } {
    try {
        return { ok: true, value: JSON.parse(text) };
    } catch {
        return { ok: false };
    }
}

/** The first {...} or [...] of [text] whose brackets close (texts inside quotes are skipped). */
function firstBalancedBlock(text: string): string | null {
    const start = text.search(/[{[]/);
    if (start < 0) return null;

    const open = text[start];
    const close = open === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
        const char = text[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (char === "\\") escaped = true;
            else if (char === "\"") inString = false;
            continue;
        }
        if (char === "\"") inString = true;
        else if (char === open) depth++;
        else if (char === close) {
            depth--;
            if (depth === 0) return text.slice(start, i + 1);
        }
    }
    return null;
}
