import type { AICallContext } from "tenshi/ai/AIClient";
import { RuleError } from "@TenshiJS/errors/RuleError";

/*
    The embeddings of Tenshi (module embeddings). Same pattern as the AI providers:

        IEmbedder (interface)  <-  LocalOnnxEmbedder / AIEmbedder / FakeEmbedder  <-  EmbedderFactory (EMBEDDINGS.PROVIDER)

    An embedder turns texts into vectors. What uses them (the RAG, the semantic matcher) never knows
    which one it is: it asks the factory for the active one.
*/

/** What a text is: a question (a search) or a piece of a document (what is searched). Some models write them differently. */
export type EmbedPurpose = "query" | "document";

/** Who embeds and what for: the same context as the AI calls (the purpose and the user go to ai_usage with the provider "ai"). */
export type EmbedContext = AICallContext;

export interface IEmbedder {
    /** "local", "ai" or "fake" */
    readonly provider: string;
    /** Saved with every vector: a different key is a different model, whose vectors are never compared with these */
    readonly modelKey: string;
    /** true when the texts leave this server (the provider "ai"): it also spends tokens and AI credits */
    readonly sendsTextOutside: boolean;
    /** One unit vector per text, in the same order */
    embed(texts: string[], purpose: EmbedPurpose, context: EmbedContext): Promise<number[][]>;
}

/** The embeddings cannot work as configured (the message says what to change). */
export class EmbeddingsError extends RuleError<"MODEL_MISSING" | "LIBRARY_MISSING" | "BAD_MODEL" | "DISABLED" | "PROVIDER"> {}

/** [vector] with length 1 (a zero vector stays as it is). */
export function normalizeVector(vector: number[]): number[] {
    const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
    return length === 0 ? vector : vector.map(value => value / length);
}
