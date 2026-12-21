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

/** A term of this many letters or more is also the beginning of a longer word ("pedido" finds "pedidos"). */
const STEM_CHARS = 5;

/**
 * The terms of a keyword search as a FULLTEXT index reads them in boolean mode: a long term is also the beginning of a longer
 * word, and without the s of its plural ("pedido" finds "pedidos", "entregas" finds "entrega"); a short one is only itself.
 * Without operators any of them is enough, ranked by how many a chunk has and how rare they are. [terms] are letters and
 * digits only (keywordTerms), so nothing in them is an operator.
 */
export function fulltextQuery(terms: string[]): string {
    return terms.map(term => (term.length < STEM_CHARS ? term : `${term.endsWith("s") ? term.slice(0, -1) : term}*`)).join(" ");
}

/** The part (0 to 1) of [terms] that [text] has (no terms = 0). */
export function termCoverage(terms: string[], text: string): number {
    if (terms.length === 0) return 0;
    const words = new Set(wordsOf(text));
    return terms.filter(term => words.has(term)).length / terms.length;
}

/** Words of a question that say nothing of what it is about, in the languages of Tenshi (folded: without accents). */
const QUESTION_WORDS = new Set([
    "cuanto", "cuanta", "cuantos", "cuantas", "cual", "cuales", "como", "cuando", "donde", "quien", "quienes", "que", "porque", "hay", "tiene", "tienen", "puedo",
    "puede", "quiero", "saber", "dime", "favor",
    "much", "many", "will", "would", "could", "should", "tell", "please", "there", "want", "know",
    "quanto", "quanta", "quantos", "quantas", "qual", "quais", "quando", "onde", "quem", "tem", "posso", "pode", "quero", "diga",
]);

/** A word without its accents and case: "Cuánto" is "cuanto". */
function folded(word: string): string {
    return word.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** The part of the terms of a question a passage has to have to be about it (hasTheWords). */
const ENOUGH_WORDS = 0.5;
/** A shorter word is only the same word; a longer one is also the beginning of another ("hora" of "horario", "domingo" of "domingos") */
const PREFIX_CHARS = 4;

/**
 * Whether [text] has the words of [question]: at least half of its terms, without the common words nor the ones every question has,
 * accents aside, and the singular for the plural. The search by meaning places a short passage ("Bread: 1,200") far from a long
 * question ("how much does the bread cost?"), and the words are then what tells that it is about it.
 */
export function hasTheWords(question: string, text: string): boolean {
    const terms = [...new Set(wordsOf(question).map(folded).filter(word => word.length >= 3 && !STOPWORDS.has(word) && !QUESTION_WORDS.has(word)))];
    if (terms.length === 0) return false;
    const words = [...new Set(wordsOf(text).map(folded))];
    const begins = (a: string, b: string) => a.length >= PREFIX_CHARS && b.startsWith(a);
    const found = terms.filter(term => words.some(word => word === term || begins(term, word) || begins(word, term)));
    return found.length / terms.length >= ENOUGH_WORDS;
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
