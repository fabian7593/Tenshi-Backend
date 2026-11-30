import ConfigManager from "tenshi/config/ConfigManager";
import { cosineSimilarity, keywordTerms, termCoverage } from "tenshi/ai/rag/Retrieval";
import { activeEmbedder, isEmbeddingsActive } from "tenshi/embeddings/EmbedderFactory";
import { EmbedContext, EmbedPurpose, IEmbedder } from "tenshi/embeddings/EmbeddingTypes";

/*
    The semantic matcher: does the evidence cover each requirement?

        const matcher = new SemanticMatcher();            // embeddings when the module is on, else keywords
        const results = await matcher.match(
            ["Five years of TypeScript", "Leads a team"],  // the requirements
            ["Built TypeScript APIs since 2019", ...],      // the evidence
            { purpose: "matching", userId });
        // [{ requirement, verdict: "covers" | "partial" | "missing", score, evidence, evidenceIndex }, ...]

    The score of a requirement is its best evidence:
      embeddings  the cosine similarity of their vectors (0 to 1; below 0 is 0);
      keywords    the part of the terms of the requirement that the evidence has (0 to 1).
    The verdict compares the score with two thresholds: covers from COVERS up, partial from PARTIAL up,
    else missing. They come from MATCHER.PROFILES.<profile> of the configuration (one pair per mode: the
    two scores have different scales) or from the application (options.thresholds, e.g. read from its
    database). calibrateThresholds() finds the best pair for a set of labelled examples.

    Nothing here is about one business: an application decides what a requirement and an evidence are.
*/

export type MatchVerdict = "covers" | "partial" | "missing";
export type MatchMode = "embeddings" | "keywords";

export interface MatcherThresholdPair {
    covers: number;
    partial: number;
}

export interface MatchResult {
    requirement: string;
    verdict: MatchVerdict;
    /** 0 to 1 (see the top for its meaning in each mode) */
    score: number;
    /** The evidence that scored best (null when there was none) */
    evidence: string | null;
    evidenceIndex: number | null;
}

export interface SemanticMatcherOptions {
    /** The embedder; null = keywords. Default: the active one when the module embeddings is on, else keywords */
    embedder?: IEmbedder | null;
    /** The thresholds; default: MATCHER.PROFILES[profile] of the configuration, of the mode */
    thresholds?: MatcherThresholdPair;
    /** The profile of MATCHER.PROFILES (an unknown one is "default") */
    profile?: string;
}

/** A labelled example: its score and the verdict a person gave it. */
export interface ScoredExample {
    score: number;
    label: MatchVerdict;
}

/** A labelled example to score with a matcher. */
export interface CalibrationExample {
    requirement: string;
    evidence: string[];
    label: MatchVerdict;
}

export interface CalibrationResult extends MatcherThresholdPair {
    /** The part (0 to 1) of the examples these thresholds classify as labelled */
    accuracy: number;
    examples: number;
}

/** The verdict of [score] with [thresholds]. */
export function verdictOf(score: number, thresholds: MatcherThresholdPair): MatchVerdict {
    if (score >= thresholds.covers) return "covers";
    return score >= thresholds.partial ? "partial" : "missing";
}

/** Rounds a threshold to 3 decimals, between 0 and 1. */
function threshold(value: number): number {
    return Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));
}

/**
 * The pair of thresholds that classifies most [examples] as they were labelled. The candidates are the
 * middle points between the scores of the examples (and just below the lowest and above the highest),
 * so the result does not depend on a step; every pair with partial <= covers is tried (prefix counts:
 * a few thousand examples take milliseconds). With no examples it answers the thresholds of 0 accuracy.
 */
export function calibrateThresholds(examples: ScoredExample[]): CalibrationResult {
    const sorted = [...examples].sort((a, b) => a.score - b.score);
    const scores = [...new Set(sorted.map(example => example.score))];
    if (scores.length === 0) return { covers: 1, partial: 1, accuracy: 0, examples: 0 };

    // candidates[b] = a threshold with exactly the first b distinct scores below it
    const candidates = scores.map((score, index) => (index === 0 ? score : (scores[index - 1] + score) / 2));
    candidates.push(scores[scores.length - 1] + 0.001);
    // below[label][b] = how many examples of that label have a score below candidates[b]
    const below: Record<MatchVerdict, number[]> = { covers: [0], partial: [0], missing: [0] };
    let position = 0;
    for (let b = 1; b < candidates.length; b++) {
        for (const label of ["covers", "partial", "missing"] as MatchVerdict[]) below[label].push(below[label][b - 1]);
        while (position < sorted.length && sorted[position].score < candidates[b]) {
            below[sorted[position].label][b]++;
            position++;
        }
    }
    const total = (label: MatchVerdict) => below[label][candidates.length - 1];

    let best = { partial: 0, covers: 0, right: -1 };
    for (let p = 0; p < candidates.length; p++) {
        for (let c = p; c < candidates.length; c++) {
            // missing below the partial threshold, partial between both, covers from the covers threshold up
            const right = below.missing[p] + (below.partial[c] - below.partial[p]) + (total("covers") - below.covers[c]);
            if (right > best.right) best = { partial: p, covers: c, right };
        }
    }
    const pair = { covers: threshold(candidates[best.covers]), partial: threshold(candidates[best.partial]) };
    // The accuracy of the rounded pair, counted again on the examples
    const right = examples.filter(example => verdictOf(example.score, pair) === example.label).length;
    return { ...pair, accuracy: right / examples.length, examples: examples.length };
}

export class SemanticMatcher {
    readonly mode: MatchMode;
    readonly thresholds: MatcherThresholdPair;
    private readonly embedder: IEmbedder | null;

    constructor(options: SemanticMatcherOptions = {}) {
        this.embedder = options.embedder !== undefined ? options.embedder : (isEmbeddingsActive() ? activeEmbedder() : null);
        this.mode = this.embedder === null ? "keywords" : "embeddings";
        this.thresholds = options.thresholds ?? SemanticMatcher.configuredThresholds(this.mode, options.profile);
    }

    /** The thresholds of MATCHER.PROFILES[profile] for [mode] (an unknown profile is "default"). */
    static configuredThresholds(mode: MatchMode, profile: string = "default"): MatcherThresholdPair {
        const profiles = ConfigManager.getInstance().getConfig().MATCHER.PROFILES;
        const pair = (profiles[profile] ?? profiles.default)[mode === "embeddings" ? "EMBEDDINGS" : "KEYWORDS"];
        return { covers: pair.COVERS, partial: pair.PARTIAL };
    }

    /** Each requirement with its verdict, its score and its best evidence, in the order of [requirements]. */
    async match(requirements: string[], evidence: string[], context: EmbedContext): Promise<MatchResult[]> {
        const scored = await this.bestEvidence(requirements, evidence, context);
        return requirements.map((requirement, index) => ({
            requirement,
            verdict: verdictOf(scored[index].score, this.thresholds),
            score: scored[index].score,
            evidence: scored[index].index === null ? null : evidence[scored[index].index!],
            evidenceIndex: scored[index].index,
        }));
    }

    /** The thresholds that classify [examples] best with the scores of this matcher (its mode). */
    async calibrate(examples: CalibrationExample[], context: EmbedContext): Promise<CalibrationResult> {
        const scored: ScoredExample[] = [];
        for (const example of examples) {
            const [best] = await this.bestEvidence([example.requirement], example.evidence, context);
            scored.push({ score: best.score, label: example.label });
        }
        return calibrateThresholds(scored);
    }

    /** The best score of each requirement and the index of its evidence. */
    private async bestEvidence(requirements: string[], evidence: string[], context: EmbedContext): Promise<Array<{ score: number; index: number | null }>> {
        if (requirements.length === 0) return [];
        if (evidence.length === 0) return requirements.map(() => ({ score: 0, index: null }));

        const scoreOf = this.embedder === null
            ? this.keywordScores(requirements, evidence)
            : await this.vectorScores(this.embedder, requirements, evidence, context);
        return scoreOf.map(row => row.reduce((best, score, index) => (score > best.score ? { score, index } : best), { score: row[0], index: 0 }));
    }

    /** score[requirement][evidence]: the part of the terms of the requirement found in the evidence. */
    private keywordScores(requirements: string[], evidence: string[]): number[][] {
        return requirements.map(requirement => {
            const terms = keywordTerms(requirement, 32);
            return evidence.map(text => termCoverage(terms, text));
        });
    }

    /** score[requirement][evidence]: the cosine similarity of their vectors (negative = 0). */
    private async vectorScores(embedder: IEmbedder, requirements: string[], evidence: string[], context: EmbedContext): Promise<number[][]> {
        const requirementVectors = await this.embedAll(embedder, requirements, "query", context);
        const evidenceVectors = await this.embedAll(embedder, evidence, "document", context);
        return requirementVectors.map(requirement => evidenceVectors.map(item => Math.max(0, cosineSimilarity(requirement, item))));
    }

    private async embedAll(embedder: IEmbedder, texts: string[], purpose: EmbedPurpose, context: EmbedContext): Promise<number[][]> {
        const batchSize = ConfigManager.getInstance().getConfig().EMBEDDINGS.BATCH_SIZE;
        const vectors: number[][] = [];
        for (let start = 0; start < texts.length; start += batchSize) {
            vectors.push(...await embedder.embed(texts.slice(start, start + batchSize), purpose, context));
        }
        return vectors;
    }
}
