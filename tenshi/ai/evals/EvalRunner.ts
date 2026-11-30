import ConfigManager, { AIEvalsConfig } from "tenshi/config/ConfigManager";
import { getAIClient } from "tenshi/ai/AI";
import { AIClient } from "tenshi/ai/AIClient";
import { structuredInstructions } from "tenshi/ai/json/StructuredOutput";
import { prompts, RenderedPrompt } from "tenshi/ai/prompts/PromptRegistry";
import { PromptRepository } from "tenshi/ai/prompts/PromptRepository";
import { PromptError } from "tenshi/ai/prompts/PromptTemplate";
import { promptsInDatabase } from "tenshi/ai/prompts/PromptSources";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { maskSecretsForLog } from "tenshi/utils/httpUtils";
import { EvalCase, EvalDataset, MetricDefinition, MetricType } from "tenshi/ai/evals/EvalTypes";
import { judgeAnswer, JudgeVerdict } from "tenshi/ai/evals/Judge";
import {
    containsScore, exactMatch, expectedOf, fieldOf, jsonOf, labelOf, precisionAtK, rankingOf, schemaScore, scoreOf,
    vectorSimilarity, wordSimilarity,
} from "tenshi/ai/evals/Metrics";
import { areaUnderCurve, bootstrapInterval, BootstrapOptions, ComparisonVerdict, mean, meanWithInterval, verdictOf } from "tenshi/ai/evals/Statistics";

/*
    Runs a dataset of the evals on a version of a prompt of the registry, and compares two
    versions:

      runEval(dataset)            every case: the prompt rendered with its variables, one call to the
                                  model (the fake provider in the tests), the metrics of the case; then
                                  for each metric its mean, its bootstrap interval and its state:
                                    pass / fail               the mean against the threshold
                                    insufficient_data         fewer scored cases than min_cases: nothing to conclude
                                    reported                  a metric without threshold
      compareReports(a, b)        the same cases of two runs, paired: for each metric the mean of the
                                  differences (b - a) and its bootstrap interval, and the verdict
                                  better / equal / worse (the interval above, around or below 0), or
                                  insufficient_data.
*/

export type MetricStatus = "pass" | "fail" | "insufficient_data" | "reported";

export interface MetricResult {
    name: string;
    type: MetricType;
    /** Cases with a score (the AUC: the cases with a score and a yes/no expected) */
    n: number;
    value: number | null;
    interval: [number, number] | null;
    threshold: number | null;
    status: MetricStatus;
}

export interface CaseResult {
    id: string;
    output: string;
    /** Why the case has no answer (a missing variable, a guardrail, the provider...) */
    error: string | null;
    /** The score of each metric for this case (null: nothing to compare); the AUC keeps the score of the answer */
    scores: Record<string, number | null>;
    /** The yes/no expected of the AUC metrics */
    labels: Record<string, boolean | null>;
    judge: Record<string, JudgeVerdict>;
}

export interface EvalReport {
    dataset: string;
    datasetHash: string;
    prompt: { key: string; version: number; origin: string };
    cases: number;
    minCases: number;
    metrics: MetricResult[];
    /** Every metric with a threshold passed, and none lacks data */
    passed: boolean;
    results: CaseResult[];
}

export interface EvalRunOptions {
    /** The version of the prompt (default: the active one, never the version B of an A/B test) */
    version?: number | null;
    /** The AI client of the answers (default getAIClient(dataset.profile)) */
    client?: AIClient;
    /** The AI client of the judge (default the same) */
    judgeClient?: AIClient;
    /** Vectors of texts for the similarity (null: by words); default: none */
    embed?: ((texts: string[]) => Promise<number[][]>) | null;
    /** The answer of a case some other way (a whole pipeline of the application) instead of one call */
    target?: (testCase: EvalCase, prompt: RenderedPrompt) => Promise<string>;
    userId?: string | null;
    /** AI.EVALS (BOOTSTRAP_SAMPLES, CONFIDENCE, SEED) */
    settings?: Partial<AIEvalsConfig>;
}

function bootstrapOptionsOf(settings: Partial<AIEvalsConfig> = {}): BootstrapOptions {
    const evals = { ...ConfigManager.getInstance().getConfig().AI.EVALS, ...settings };
    return { samples: evals.BOOTSTRAP_SAMPLES, confidence: evals.CONFIDENCE, seed: evals.SEED };
}

/** The answer of the model for one case. */
async function answerOf(testCase: EvalCase, rendered: RenderedPrompt, client: AIClient, dataset: EvalDataset, userId: string | null): Promise<string> {
    const request = rendered.toRequest(testCase.input);
    if (rendered.outputSchema) {
        // Like the first attempt of a structured call: the schema metric measures the model, not the retries
        request.system = [request.system ?? "", structuredInstructions(rendered.outputSchema)].filter(part => part !== "").join("\n\n");
        request.responseFormat = { type: "json", schema: rendered.outputSchema, name: "answer" };
    }
    const result = await client.chat(request, rendered.context({ purpose: `eval:${dataset.name}`.slice(0, 100), userId }));
    return result.text;
}

/** The score of one case-level metric (the AUC gives the score of the answer). */
async function caseScore(metric: MetricDefinition, testCase: EvalCase, output: string, failed: boolean, rendered: RenderedPrompt | null,
                         options: EvalRunOptions, judgeClient: AIClient, dataset: EvalDataset, result: CaseResult): Promise<number | null> {
    const expected = expectedOf(testCase.expected, metric.field);
    switch (metric.type) {
        case "exact": {
            // A field of the JSON answer; the whole JSON when an object is expected; else the text
            const actual = metric.field ? fieldOf(jsonOf(output), metric.field) : (expected !== null && typeof expected === "object" ? jsonOf(output) : output);
            return exactMatch(failed ? undefined : actual, expected, metric.caseSensitive);
        }
        case "contains":
            return containsScore(failed ? "" : (metric.field ? fieldOf(jsonOf(output), metric.field) : output), expected, metric);
        case "schema":
            return schemaScore(output, metric.schema ?? rendered?.outputSchema ?? null);
        case "similarity": {
            if (expected === null || expected === undefined) return null;
            const reference = typeof expected === "string" ? expected : JSON.stringify(expected);
            const actual = metric.field ? String(fieldOf(jsonOf(output), metric.field) ?? "") : output;
            if (failed || actual.trim() === "") return 0;
            if (options.embed) {
                const [a, b] = await options.embed([actual, reference]);
                return vectorSimilarity(a, b);
            }
            return wordSimilarity(actual, reference);
        }
        case "judge": {
            const verdict = await judgeAnswer(failed ? "" : output, {
                rubric: metric.rubric!, task: testCase.input ?? rendered?.text ?? "", expected: testCase.expected, client: judgeClient,
                context: { purpose: `eval-judge:${dataset.name}`.slice(0, 100), userId: options.userId ?? null },
            });
            result.judge[metric.name] = verdict;
            return verdict.score;
        }
        case "precision_at_k":
            return precisionAtK(failed ? [] : rankingOf(output, metric.field), expected, metric.k ?? 3);
        case "auc": {
            const label = labelOf(testCase.expected !== null && typeof testCase.expected === "object" && !Array.isArray(testCase.expected)
                ? (testCase.expected as Record<string, unknown>).label : testCase.expected);
            result.labels[metric.name] = label;
            return label === null || failed ? null : scoreOf(output, metric.field);
        }
    }
}

/** The AUC of a metric over [results] (the cases with a score and a label), with its interval. */
function aucOf(name: string, results: CaseResult[], options: BootstrapOptions): { n: number; value: number | null; interval: [number, number] | null } {
    const points = results
        .map(result => ({ score: result.scores[name], label: result.labels[name] }))
        .filter((point): point is { score: number; label: boolean } => typeof point.score === "number" && typeof point.label === "boolean");
    const scores = points.map(point => point.score);
    const labels = points.map(point => point.label);
    const value = areaUnderCurve(scores, labels);
    if (!Number.isFinite(value)) return { n: points.length, value: null, interval: null };
    const interval = bootstrapInterval(points.length, indexes => areaUnderCurve(indexes.map(i => scores[i]), indexes.map(i => labels[i])), options);
    return { n: points.length, value, interval };
}

/** The state of a metric: enough cases first, then its threshold. */
function statusOf(metric: MetricDefinition, n: number, value: number | null, minCases: number): MetricStatus {
    if (n < minCases || value === null) return "insufficient_data";
    if (metric.threshold === null || metric.threshold === undefined) return "reported";
    return value >= metric.threshold ? "pass" : "fail";
}

/** Runs [dataset] on one version of its prompt (see the top of the file). */
export async function runEval(dataset: EvalDataset, options: EvalRunOptions = {}): Promise<EvalReport> {
    const client = options.client ?? getAIClient(dataset.profile);
    const judgeClient = options.judgeClient ?? client;
    const userId = options.userId ?? null;
    const bootstrap = bootstrapOptionsOf(options.settings);
    const results: CaseResult[] = [];
    let used: { key: string; version: number; origin: string } | null = null;

    for (const testCase of dataset.cases) {
        const result: CaseResult = { id: testCase.id, output: "", error: null, scores: {}, labels: {}, judge: {} };
        let rendered: RenderedPrompt | null = null;
        try {
            rendered = await prompts.get(dataset.prompt).render({ ...dataset.variables, ...testCase.variables },
                { userId, version: options.version ?? null, ignoreExperiment: true, subject: `eval:${testCase.id}` });
            used = used ?? { key: rendered.key, version: rendered.version, origin: rendered.origin };
            result.output = options.target ? await options.target(testCase, rendered) : await answerOf(testCase, rendered, client, dataset, userId);
        } catch (error: any) {
            // A prompt that does not exist is a problem of the dataset, not of a case
            if (error instanceof PromptError && error.code === "not_found") throw error;
            result.error = maskSecretsForLog(String(error?.message ?? error)).slice(0, 300);
        }
        for (const metric of dataset.metrics) {
            result.scores[metric.name] = await caseScore(metric, testCase, result.output, result.error !== null, rendered, options, judgeClient, dataset, result);
        }
        results.push(result);
    }

    const metrics: MetricResult[] = dataset.metrics.map(metric => {
        if (metric.type === "auc") {
            const auc = aucOf(metric.name, results, bootstrap);
            return { name: metric.name, type: metric.type, ...auc, threshold: metric.threshold ?? null, status: statusOf(metric, auc.n, auc.value, dataset.minCases) };
        }
        const scores = results.map(result => result.scores[metric.name]).filter((score): score is number => typeof score === "number");
        const { value, interval } = scores.length > 0 ? meanWithInterval(scores, bootstrap) : { value: null, interval: null };
        return { name: metric.name, type: metric.type, n: scores.length, value, interval, threshold: metric.threshold ?? null, status: statusOf(metric, scores.length, value, dataset.minCases) };
    });

    return {
        dataset: dataset.name, datasetHash: dataset.hash, prompt: used ?? { key: dataset.prompt, version: options.version ?? 0, origin: "none" },
        cases: dataset.cases.length, minCases: dataset.minCases, metrics,
        passed: metrics.every(metric => metric.status === "pass" || metric.status === "reported"), results,
    };
}

//*************************************** */
//   Comparison of two versions
//*************************************** */

export interface MetricComparison {
    name: string;
    type: MetricType;
    /** Cases scored in both runs */
    n: number;
    baseline: number | null;
    candidate: number | null;
    /** candidate - baseline */
    difference: number | null;
    interval: [number, number] | null;
    verdict: ComparisonVerdict;
}

export interface ComparisonReport {
    dataset: string;
    baseline: EvalReport["prompt"];
    candidate: EvalReport["prompt"];
    metrics: MetricComparison[];
    /** worse in any metric */
    worse: boolean;
}

/** [candidate] against [baseline], case by case (see the top of the file). */
export function compareReports(baseline: EvalReport, candidate: EvalReport, minCases: number = candidate.minCases,
                               settings: Partial<AIEvalsConfig> = {}): ComparisonReport {
    const bootstrap = bootstrapOptionsOf(settings);
    const byId = new Map(baseline.results.map(result => [result.id, result]));
    const metrics = candidate.metrics.map((metric): MetricComparison => {
        const pairs = candidate.results
            .map(result => ({ after: result, before: byId.get(result.id) }))
            .filter((pair): pair is { after: CaseResult; before: CaseResult } =>
                pair.before !== undefined && typeof pair.after.scores[metric.name] === "number" && typeof pair.before.scores[metric.name] === "number");
        const base = { name: metric.name, type: metric.type, n: pairs.length };
        if (metric.type === "auc") {
            const valid = pairs.filter(pair => typeof pair.after.labels[metric.name] === "boolean");
            const labels = valid.map(pair => pair.after.labels[metric.name] as boolean);
            const before = valid.map(pair => pair.before.scores[metric.name] as number);
            const after = valid.map(pair => pair.after.scores[metric.name] as number);
            const auc = (scores: number[], indexes: number[]) => areaUnderCurve(indexes.map(i => scores[i]), indexes.map(i => labels[i]));
            const all = labels.map((_, index) => index);
            const difference = auc(after, all) - auc(before, all);
            const interval = valid.length < minCases || !Number.isFinite(difference) ? null
                : bootstrapInterval(valid.length, indexes => auc(after, indexes) - auc(before, indexes), bootstrap);
            return { ...base, n: valid.length, baseline: finite(auc(before, all)), candidate: finite(auc(after, all)), difference: finite(difference), interval, verdict: verdictOf(interval) };
        }
        const differences = pairs.map(pair => (pair.after.scores[metric.name] as number) - (pair.before.scores[metric.name] as number));
        const interval = pairs.length < minCases ? null : bootstrapInterval(differences.length, indexes => mean(indexes.map(i => differences[i])), bootstrap);
        return {
            ...base,
            baseline: pairs.length > 0 ? mean(pairs.map(pair => pair.before.scores[metric.name] as number)) : null,
            candidate: pairs.length > 0 ? mean(pairs.map(pair => pair.after.scores[metric.name] as number)) : null,
            difference: pairs.length > 0 ? mean(differences) : null, interval, verdict: verdictOf(interval),
        };
    });
    return { dataset: candidate.dataset, baseline: baseline.prompt, candidate: candidate.prompt, metrics, worse: metrics.some(metric => metric.verdict === "worse") };
}

function finite(value: number): number | null {
    return Number.isFinite(value) ? value : null;
}

/**
 * The version to compare [candidate] with when nobody says which (module prompts): the active one when
 * the candidate is another (a draft against what is in use), else the version that was active before.
 * null without the database or when there is none.
 */
export async function defaultBaseline(key: string, candidate: number): Promise<number | null> {
    if (!promptsInDatabase()) return null;
    const repository = new PromptRepository(Database.current()!.manager);
    const prompt = await repository.findPrompt(key);
    if (prompt === null) return null;
    const active = await repository.findVersionById(prompt.active_version_id);
    if (active !== null && active.version !== candidate) return active.version;
    return (await repository.findVersionById(prompt.previous_version_id))?.version ?? null;
}
