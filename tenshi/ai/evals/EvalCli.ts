import fs from "fs";
import path from "path";
import { EvalDataset, loadDataset } from "tenshi/ai/evals/EvalTypes";
import { compareReports, ComparisonReport, defaultBaseline, EvalReport, EvalRunOptions, runEval } from "tenshi/ai/evals/EvalRunner";

/*
    The command of the evals (; its entry is tenshi/cli/evals.ts):

        npm run evals -- <dataset> [--ci] [--version=N] [--compare] [--baseline=M] [--out=report.json]

      <dataset>      a name of AI.EVALS.DIR (evals/<name>.json) or a path to a .json file
      --version=N    the version of the prompt to evaluate (default the active one; 0 = the seed file)
      --compare      also run the version to compare with: --baseline=M, or by default the active one
                     (or the previous one when N is the active one); needs the module prompts
      --ci           exit code 1 when a metric with a threshold is below it or has not enough cases, or
                     when the comparison says "worse" in any metric
      --out=FILE     writes the whole report (JSON)

    The versions of the database are read when the database is configured (--version and --compare
    connect to it); without it the prompt is the seed file of the project (version 0).
*/

export interface EvalCommand {
    dataset: string;
    ci: boolean;
    version: number | null;
    compare: boolean;
    baseline: number | null;
    out: string | null;
}

export const EVALS_USAGE = "Usage: npm run evals -- <dataset> [--ci] [--version=N] [--compare] [--baseline=M] [--out=report.json]";

/** The value of --name=value or --name value in [args]. */
function optionOf(args: string[], name: string): string | null {
    const index = args.findIndex(arg => arg === `--${name}` || arg.startsWith(`--${name}=`));
    if (index < 0) return null;
    const arg = args[index];
    if (arg.includes("=")) return arg.slice(arg.indexOf("=") + 1);
    const next = args[index + 1];
    return next !== undefined && !next.startsWith("--") ? next : null;
}

function versionOption(args: string[], name: string): number | null {
    const value = optionOf(args, name);
    if (value === null) return null;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 0) throw new Error(`--${name} must be a version number (0 or more)`);
    return number;
}

/** The command in [args] (what comes after "npm run evals --"), or throws EVALS_USAGE. */
export function parseEvalArgs(args: string[]): EvalCommand {
    const valued = new Set(["version", "baseline", "out"]);
    const words = args.filter((arg, index) => !arg.startsWith("--") && !(index > 0 && valued.has(args[index - 1].replace(/^--/, ""))));
    if (words.length !== 1) throw new Error(EVALS_USAGE);
    return {
        dataset: words[0], ci: args.includes("--ci"), version: versionOption(args, "version"),
        compare: args.includes("--compare") || optionOf(args, "baseline") !== null, baseline: versionOption(args, "baseline"), out: optionOf(args, "out"),
    };
}

/** Whether the command needs the versions of the database. */
export function needsDatabase(command: EvalCommand): boolean {
    return command.compare || (command.version !== null && command.version > 0);
}

function percent(value: number | null): string {
    return value === null ? "-" : `${(value * 100).toFixed(1)}%`;
}

function interval(value: [number, number] | null): string {
    return value === null ? "" : ` [${percent(value[0])} .. ${percent(value[1])}]`;
}

/** The lines of a report for the console. */
export function formatReport(report: EvalReport, comparison: ComparisonReport | null = null): string[] {
    const lines = [
        `Dataset ${report.dataset} (${report.cases} cases, at least ${report.minCases} to conclude): prompt ${report.prompt.key} v${report.prompt.version} (${report.prompt.origin})`,
        ...report.metrics.map(metric =>
            `  ${metric.name} (${metric.type}): ${metric.type === "auc" ? (metric.value === null ? "-" : metric.value.toFixed(3)) : percent(metric.value)}` +
            `${interval(metric.interval)} n=${metric.n}` +
            `${metric.threshold === null ? "" : ` threshold ${percent(metric.threshold)}`} -> ${metric.status === "insufficient_data" ? "insufficient data" : metric.status}`),
    ];
    const failed = report.results.filter(result => result.error !== null);
    if (failed.length > 0) lines.push(`  ${failed.length} case(s) without an answer: ${failed.slice(0, 5).map(result => `${result.id} (${result.error})`).join("; ")}`);
    if (comparison !== null) {
        lines.push(`Comparison: v${comparison.candidate.version} against v${comparison.baseline.version}`);
        for (const metric of comparison.metrics) {
            const change = metric.difference === null ? "-" : `${metric.difference >= 0 ? "+" : ""}${(metric.difference * 100).toFixed(1)} pts`;
            lines.push(`  ${metric.name}: ${change}${interval(metric.interval)} n=${metric.n} -> ${metric.verdict === "insufficient_data" ? "insufficient data" : metric.verdict}`);
        }
    }
    lines.push(report.passed && !(comparison?.worse ?? false) ? "Result: PASSED" : "Result: FAILED");
    return lines;
}

export interface EvalCommandIO {
    log(line: string): void;
    /** The options of the runs (the AI clients of the tests) */
    runOptions?: EvalRunOptions;
    loadDataset?: (nameOrPath: string) => EvalDataset;
}

/** Runs [command]: returns the exit code (0, or 1 in --ci when it failed) and the reports. */
export async function runEvalCommand(command: EvalCommand, io: EvalCommandIO): Promise<{ code: number; report: EvalReport; comparison: ComparisonReport | null }> {
    const dataset = (io.loadDataset ?? loadDataset)(command.dataset);
    const report = await runEval(dataset, { ...io.runOptions, version: command.version });
    let comparison: ComparisonReport | null = null;
    if (command.compare) {
        const baseline = command.baseline ?? await defaultBaseline(dataset.prompt, report.prompt.version);
        if (baseline === null) {
            throw new Error(`There is no version to compare v${report.prompt.version} of ${dataset.prompt} with: pass --baseline=<version> (the versions are in the module prompts)`);
        }
        comparison = compareReports(await runEval(dataset, { ...io.runOptions, version: baseline }), report, dataset.minCases, io.runOptions?.settings);
    }
    formatReport(report, comparison).forEach(line => io.log(line));
    if (command.out) {
        fs.mkdirSync(path.dirname(path.resolve(command.out)), { recursive: true });
        fs.writeFileSync(path.resolve(command.out), JSON.stringify({ report, comparison }, null, 2), "utf8");
        io.log(`Report written to ${path.resolve(command.out)}`);
    }
    const failed = !report.passed || (comparison?.worse ?? false);
    return { code: command.ci && failed ? 1 : 0, report, comparison };
}
