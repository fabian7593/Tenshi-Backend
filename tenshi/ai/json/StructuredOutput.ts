import { describeSchema, JsonSchema, validateJsonSchema } from "tenshi/ai/json/JsonSchema";
import { extractJson, JsonExtractionError } from "tenshi/ai/json/extractJson";

/*
    The pieces of a structured call (JSON schema → validated object):

      1. the system prompt says what to answer: only JSON with this shape;
      2. the answer is parsed (extractJson) and validated (validateJsonSchema) by the code;
      3. when it fails, the model gets its own answer back with the problems, and tries again
         (AIClient.structured does the loop, with a maximum of attempts).

    Telling the model exactly what was wrong fixes most mistakes in one more attempt, which is
    cheaper and more reliable than a longer prompt.
*/

/** The instructions added to the system prompt of a structured call. */
export function structuredInstructions(schema: JsonSchema): string {
    return [
        "Answer ONLY with one JSON value that follows the JSON schema below.",
        "No explanations, no markdown, no code fences.",
        `Shape: ${describeSchema(schema)}`,
        `JSON schema: ${JSON.stringify(schema)}`,
    ].join("\n");
}

export type StructuredParse<T> = { ok: true; value: T } | { ok: false; problems: string[] };

/** Parses and validates an answer of the model. */
export function parseStructuredAnswer<T>(text: string, schema: JsonSchema): StructuredParse<T> {
    let value: unknown;
    try {
        value = extractJson(text);
    } catch (error) {
        return { ok: false, problems: [error instanceof JsonExtractionError ? error.message : "The answer is not valid JSON"] };
    }
    const problems = validateJsonSchema(value, schema);
    return problems.length === 0 ? { ok: true, value: value as T } : { ok: false, problems };
}

/** The message that asks the model to fix its previous answer. */
export function retryInstructions(problems: string[]): string {
    return "Your previous answer was not valid. Problems:\n" +
        problems.slice(0, 10).map(problem => `- ${problem}`).join("\n") +
        "\nAnswer again with ONLY the corrected JSON.";
}
