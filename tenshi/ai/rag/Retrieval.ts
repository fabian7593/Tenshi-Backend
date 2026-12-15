import { RagHit } from "tenshi/ai/rag/RagTypes";

/*
    Helpers of the retrieval half of RAG and of the semantic matcher: the search terms of a text, how
    many of them another text has, the fusion of two rankings and the cosine similarity of two vectors.
*/

/** Very common words (Spanish and English) that would match every chunk. */
const STOPWORDS = new Set([
    "the", "and", "for", "are", "was", "with", "that", "this", "from", "what", "which", "who", "how", "why",
    "when", "where", "does", "have", "has", "can", "you", "your", "about", "into", "than", "then",
    "los", "las", "una", "uno", "unos", "unas", "del", "por", "para", "con", "que", "como", "cual", "cuál",
    "qué", "quien", "quién", "donde", "dónde", "cuando", "cuándo", "sus", "son", "est", "esta", "este", "esto", "pero",
]);

/** The words of a text, in lowercase (letters and digits of any language). */
export function wordsOf(text: string): string[] {
    return (String(text ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

/** The search terms of a text: distinct words of 3+ letters that are not stopwords ([max] at most). */
export function keywordTerms(text: string, max: number = 8): string[] {
    const terms = wordsOf(text).filter(word => word.length >= 3 && !STOPWORDS.has(word));
    return [...new Set(terms)].slice(0, max);
}

/** The part (0 to 1) of [terms] that [text] has (no terms = 0). */
export function termCoverage(terms: string[], text: string): number {
    if (terms.length === 0) return 0;
    const words = new Set(wordsOf(text));
    return terms.filter(term => words.has(term)).length / terms.length;
}

/**
 * Reciprocal Rank Fusion: merges rankings without comparing their scores (a cosine similarity and a
 * FULLTEXT relevance have different scales). Each list gives 1 / (k + position) to each of its hits
 * (position 1 is the first); a chunk found by several lists adds them all and says it was found by
 * each one. k = 60 is the usual value: a bigger k makes the top positions weigh less. A tie keeps the
 * order in which the hits were first seen (the first list first).
 */
export function reciprocalRankFusion(rankings: RagHit[][], k: number = 60): RagHit[] {
    const fused = new Map<number, RagHit>();
    for (const ranking of rankings) {
        ranking.forEach((hit, index) => {
            const contribution = 1 / (k + index + 1);
            const existing = fused.get(hit.chunkId);
            // 3.1.19: the similarity of the vectors stays, whichever ranking found the chunk first
            fused.set(hit.chunkId, existing
                ? { ...existing, score: existing.score + contribution, matchedBy: [...new Set([...existing.matchedBy, ...hit.matchedBy])],
                    ...(existing.similarity === undefined && hit.similarity !== undefined ? { similarity: hit.similarity } : {}) }
                : { ...hit, score: contribution });
        });
    }
    return [...fused.values()].sort((a, b) => b.score - a.score);
}

/** Cosine similarity of two vectors of the same length (1 = same direction, 0 = unrelated). */
export function cosineSimilarity(a: number[], b: number[]): number {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }
    return normA === 0 || normB === 0 ? 0 : dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
