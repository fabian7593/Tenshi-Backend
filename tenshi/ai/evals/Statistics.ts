/*
    The numbers of the evals: means with a bootstrap interval, the AUC of a score against a
    yes/no label, and the paired comparison of two versions. The bootstrap uses a seeded random
    generator (AI.EVALS.SEED), so the same results give the same report every run.
*/

/** A random generator from a seed (mulberry32): numbers in [0, 1), always the same for the same seed. */
export function seededRandom(seed: number): () => number {
    let state = (Math.floor(seed) >>> 0) || 0x9e3779b9;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function mean(values: number[]): number {
    return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** The value at [fraction] (0..1) of sorted numbers, interpolated. */
export function quantile(sorted: number[], fraction: number): number {
    if (sorted.length === 0) return 0;
    const position = (sorted.length - 1) * Math.min(1, Math.max(0, fraction));
    const below = Math.floor(position);
    const above = Math.ceil(position);
    return sorted[below] + (sorted[above] - sorted[below]) * (position - below);
}

export interface BootstrapOptions {
    samples: number;
    confidence: number;
    seed: number;
}

/**
 * The percentile bootstrap interval of [statistic] over [count] items: [samples] times, [count] items
 * are drawn with replacement (their indexes) and the statistic is computed on them. A statistic that
 * cannot be computed on a draw (NaN: an AUC without both classes) is skipped.
 */
export function bootstrapInterval(count: number, statistic: (indexes: number[]) => number, options: BootstrapOptions): [number, number] | null {
    if (count === 0) return null;
    const random = seededRandom(options.seed);
    const values: number[] = [];
    for (let sample = 0; sample < options.samples; sample++) {
        const indexes = Array.from({ length: count }, () => Math.floor(random() * count));
        const value = statistic(indexes);
        if (Number.isFinite(value)) values.push(value);
    }
    if (values.length === 0) return null;
    values.sort((a, b) => a - b);
    const alpha = (1 - options.confidence) / 2;
    return [quantile(values, alpha), quantile(values, 1 - alpha)];
}

/** The mean of [values] and its bootstrap interval. */
export function meanWithInterval(values: number[], options: BootstrapOptions): { value: number; interval: [number, number] | null } {
    return { value: mean(values), interval: bootstrapInterval(values.length, indexes => mean(indexes.map(index => values[index])), options) };
}

/**
 * The area under the ROC curve of [scores] for the yes/no [labels] (Mann–Whitney: the chance that a
 * random "yes" scores above a random "no"; ties count half). NaN when one of the classes is missing.
 */
export function areaUnderCurve(scores: number[], labels: boolean[]): number {
    const positives = scores.filter((_, index) => labels[index]);
    const negatives = scores.filter((_, index) => !labels[index]);
    if (positives.length === 0 || negatives.length === 0) return NaN;
    let wins = 0;
    for (const positive of positives) {
        for (const negative of negatives) {
            wins += positive > negative ? 1 : positive === negative ? 0.5 : 0;
        }
    }
    return wins / (positives.length * negatives.length);
}

/** better: the interval of the difference is above 0; worse: below 0; equal: it holds 0. */
export type ComparisonVerdict = "better" | "equal" | "worse" | "insufficient_data";

/** The verdict of a difference from its interval. */
export function verdictOf(interval: [number, number] | null): ComparisonVerdict {
    if (interval === null) return "insufficient_data";
    if (interval[0] > 0) return "better";
    if (interval[1] < 0) return "worse";
    return "equal";
}
