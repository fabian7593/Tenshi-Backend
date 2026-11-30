import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import ConfigManager, { APP_ROOT } from "tenshi/config/ConfigManager";
import { JsonSchema } from "tenshi/ai/json/JsonSchema";
import { isPromptKey } from "tenshi/ai/prompts/PromptContent";

/*
    The datasets of the evals: one JSON file per dataset in AI.EVALS.DIR (default evals/,
    relative to the project), kept in the repository with the code they check.

        {
          "name": "ai.task_extractor",
          "prompt": "ai.task_extractor",          the prompt of the registry it evaluates
          "profile": "fast",                      the AI profile of the calls (default "default")
          "min_cases": 10,                        optional: fewer scored cases = "insufficient_data"
          "variables": { "company": "ACME" },     optional: values of the template for every case
          "metrics": [
            { "name": "valid", "type": "schema", "threshold": 1 },
            { "name": "priority", "type": "exact", "field": "priority", "threshold": 0.8 },
            { "name": "quality", "type": "judge", "rubric": "It names the task and its date", "threshold": 0.7 }
          ],
          "cases": [
            { "id": "bill", "input": "Pay the bill before 2026-12-05", "expected": { "priority": "high" }, "labels": ["dates"] }
          ]
        }

    The metrics: exact, contains, schema, similarity (embeddings when the module embeddings is on, words
    otherwise), judge (an LLM with a rubric that must quote the answer), precision_at_k (a ranked list
    against the relevant items) and auc (a score of the answer against a yes/no expected). A metric with a
    threshold makes the CI mode fail when its mean is below it.
*/

export const METRIC_TYPES = ["exact", "contains", "schema", "similarity", "judge", "precision_at_k", "auc"] as const;
export type MetricType = typeof METRIC_TYPES[number];

export interface MetricDefinition {
    name: string;
    type: MetricType;
    /** The CI mode fails when the mean is below it (0..1); none = only reported */
    threshold?: number | null;
    /** A field of the JSON answer to compare ("priority", "result.score"); none = the whole answer */
    field?: string | null;
    /** exact and contains: compare capitals too (default false) */
    caseSensitive?: boolean;
    /** contains: 1 only when every expected text is there (default: the part of them that is) */
    all?: boolean;
    /** schema: the schema (default: the output_schema of the prompt version) */
    schema?: JsonSchema | null;
    /** judge: what a good answer has */
    rubric?: string | null;
    /** precision_at_k: how many of the first items count (default 3) */
    k?: number;
}

export interface EvalCase {
    id: string;
    /** The user message (the prompt is then the system prompt); none = the prompt is the user message */
    input: string | null;
    /** Values of the template of this case (they replace the ones of the dataset) */
    variables: Record<string, unknown>;
    /** What a good answer is: a text, an object (fields), a list (contains, precision_at_k) or true/false (auc); undefined: none */
    expected: unknown;
    labels: string[];
}

export interface EvalDataset {
    name: string;
    description: string | null;
    prompt: string;
    profile: string;
    minCases: number;
    variables: Record<string, unknown>;
    metrics: MetricDefinition[];
    cases: EvalCase[];
    /** SHA-256 of the file: the report says which data it measured */
    hash: string;
    /** The file it was read from (null: built in code) */
    file: string | null;
}

/** A dataset that cannot be used: the message says what is wrong. */
export class EvalDatasetError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "EvalDatasetError";
    }
}

function plainObject(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function metricOf(raw: unknown, index: number): MetricDefinition {
    const item = plainObject(raw);
    const type = String(item.type ?? "") as MetricType;
    if (!METRIC_TYPES.includes(type)) {
        throw new EvalDatasetError(`metrics[${index}].type must be one of ${METRIC_TYPES.join(", ")}`);
    }
    const name = typeof item.name === "string" && item.name.trim() !== "" ? item.name.trim() : type;
    const threshold = item.threshold === undefined || item.threshold === null ? null : Number(item.threshold);
    if (threshold !== null && (!Number.isFinite(threshold) || threshold < 0 || threshold > 1)) {
        throw new EvalDatasetError(`metrics[${index}] (${name}): threshold must be a number from 0 to 1`);
    }
    if (type === "judge" && (typeof item.rubric !== "string" || item.rubric.trim() === "")) {
        throw new EvalDatasetError(`metrics[${index}] (${name}): a judge needs a rubric`);
    }
    const k = item.k === undefined ? 3 : Number(item.k);
    if (!Number.isInteger(k) || k < 1) throw new EvalDatasetError(`metrics[${index}] (${name}): k must be a whole number of 1 or more`);
    return {
        name, type, threshold,
        field: typeof item.field === "string" && item.field !== "" ? item.field : null,
        caseSensitive: item.case_sensitive === true, all: item.all === true,
        schema: item.schema === undefined || item.schema === null ? null : plainObject(item.schema) as JsonSchema,
        rubric: typeof item.rubric === "string" ? item.rubric : null, k,
    };
}

/** A dataset checked from its parsed JSON ([text] is the file, for its hash). */
export function parseDataset(raw: unknown, text: string = JSON.stringify(raw), file: string | null = null): EvalDataset {
    const data = plainObject(raw);
    const name = typeof data.name === "string" && data.name.trim() !== "" ? data.name.trim() : (file ? path.basename(file, ".json") : "");
    if (name === "") throw new EvalDatasetError("A dataset needs a name");
    if (!isPromptKey(data.prompt)) throw new EvalDatasetError(`The dataset ${name} needs "prompt": the key of a prompt of the registry`);
    if (!Array.isArray(data.metrics) || data.metrics.length === 0) throw new EvalDatasetError(`The dataset ${name} needs at least one metric`);
    if (!Array.isArray(data.cases)) throw new EvalDatasetError(`The dataset ${name} needs "cases" (a list)`);
    const metrics = data.metrics.map(metricOf);
    const names = metrics.map(metric => metric.name);
    const repeated = names.find((metric, index) => names.indexOf(metric) !== index);
    if (repeated) throw new EvalDatasetError(`The dataset ${name} has two metrics named "${repeated}"`);

    const seen = new Set<string>();
    const cases = data.cases.map((rawCase, index): EvalCase => {
        const item = plainObject(rawCase);
        const id = item.id === undefined || item.id === null || String(item.id).trim() === "" ? `case-${index + 1}` : String(item.id);
        if (seen.has(id)) throw new EvalDatasetError(`The dataset ${name} has two cases with the id "${id}"`);
        seen.add(id);
        if (item.input !== undefined && item.input !== null && typeof item.input !== "string") {
            throw new EvalDatasetError(`The case ${id} of ${name}: input must be a text`);
        }
        return {
            id, input: typeof item.input === "string" ? item.input : null, variables: plainObject(item.variables),
            // undefined: nothing to compare; null is a value (an answer that must be null)
            expected: item.expected,
            labels: Array.isArray(item.labels) ? item.labels.map(String) : [],
        };
    });
    const minCases = data.min_cases === undefined ? ConfigManager.getInstance().getConfig().AI.EVALS.MIN_CASES : Number(data.min_cases);
    if (!Number.isInteger(minCases) || minCases < 1) throw new EvalDatasetError(`The dataset ${name}: min_cases must be a whole number of 1 or more`);
    return {
        name, description: typeof data.description === "string" ? data.description : null, prompt: data.prompt as string,
        profile: typeof data.profile === "string" && data.profile !== "" ? data.profile : "default",
        minCases, variables: plainObject(data.variables), metrics, cases,
        hash: createHash("sha256").update(text, "utf8").digest("hex"), file,
    };
}

/** The file of [nameOrPath]: a path to a .json file, or the name of a dataset of AI.EVALS.DIR. */
export function datasetFile(nameOrPath: string): string {
    if (nameOrPath.toLowerCase().endsWith(".json") || nameOrPath.includes("/") || nameOrPath.includes("\\")) {
        return path.resolve(nameOrPath);
    }
    const dir = ConfigManager.getInstance().getConfig().AI.EVALS.DIR;
    return path.resolve(path.isAbsolute(dir) ? dir : path.join(APP_ROOT, dir), `${nameOrPath}.json`);
}

/** Reads and checks the dataset [nameOrPath]. */
export function loadDataset(nameOrPath: string): EvalDataset {
    const file = datasetFile(nameOrPath);
    if (!fs.existsSync(file)) throw new EvalDatasetError(`There is no dataset ${file}`);
    const text = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        throw new EvalDatasetError(`${file} is not valid JSON`);
    }
    return parseDataset(raw, text, file);
}
