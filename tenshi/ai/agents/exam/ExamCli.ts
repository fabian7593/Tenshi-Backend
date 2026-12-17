import ConfigManager from "tenshi/config/ConfigManager";
import { getAIClient } from "tenshi/ai/AI";
import { agentProfileOf, resolveAIProfile } from "tenshi/ai/AIConfig";
import { didText, examPasses, runAgentExam } from "tenshi/ai/agents/exam/AgentExam";
import { ExamRepository } from "tenshi/ai/agents/exam/ExamRepository";
import { EXAM_VERSION, examTasks } from "tenshi/ai/agents/exam/ExamTasks";

/*
    3.1.23: the exam of a model from the command line (npm run ai:exam), to choose a model before it serves anybody:

        --profile=name    the AI profile to examine (the one of the agents by default)
        --runs=N          how many times each task is asked (AI.AGENTS.EXAM.RUNS by default)
        --task=id         only this task (then nothing is kept)
        --save            keeps the result in the database, where the server reads it
        --json            the result as JSON, without the report

    The exit code is 0 when the model passes and 1 when it does not (a CI may check a model before a release).
*/

export interface ExamCommand {
    profile: string | null;
    runs: number | null;
    task: string | null;
    save: boolean;
    json: boolean;
}

export function parseExamArgs(args: string[]): ExamCommand {
    const command: ExamCommand = { profile: null, runs: null, task: null, save: false, json: false };
    for (const arg of args) {
        const [name, value = ""] = arg.split(/=(.*)/s);
        if (name === "--profile" && value !== "") command.profile = value;
        else if (name === "--task" && value !== "") command.task = value;
        else if (name === "--runs" && Number.isInteger(Number(value)) && Number(value) > 0) command.runs = Number(value);
        else if (name === "--save") command.save = true;
        else if (name === "--json") command.json = true;
        else throw new Error(`"${arg}" is not an option. Use --profile=name, --runs=N, --task=id, --save or --json`);
    }
    if (command.task !== null && command.save) throw new Error("--save keeps a whole exam: take --task away");
    return command;
}

/** Runs [command], tells it to [log] and answers the exit code. */
export async function runExamCommand(command: ExamCommand, log: (line: string) => void): Promise<number> {
    const ai = ConfigManager.getInstance().getConfig().AI;
    const profile = command.profile ?? agentProfileOf(ai);
    const { provider, model } = resolveAIProfile(ai, profile);
    const tasks = examTasks().filter(task => command.task === null || task.id === command.task);
    if (tasks.length === 0) throw new Error(`There is no task "${command.task}". The tasks: ${examTasks().map(task => task.id).join(", ")}`);
    const runs = command.runs ?? ai.AGENTS.EXAM.RUNS;
    const say = command.json ? () => undefined : log;
    say(`The exam of ${provider}/${model} (profile "${profile}"): ${tasks.length} task(s), ${runs} time(s) each\n`);

    const started = Date.now();
    const result = await runAgentExam(getAIClient(profile), {
        runs, tasks,
        onProgress: (done, total, task, passed, outcome) =>
            say(`  ${String(done).padStart(3)}/${total}  ${passed ? "right" : "WRONG"}  ${task.id}${passed ? "" : `\n               expected: ${task.expected}\n               it did:   ${didText(outcome)}`}`),
    });
    const minimum = ai.AGENTS.EXAM.MIN_PERCENT;
    const passes = examPasses(result, minimum);
    if (command.save) {
        const exams = new ExamRepository();
        const id = await exams.create(provider, model, EXAM_VERSION, result.total, null, "running");
        await exams.finish(id, result);
    }
    if (command.json) {
        log(JSON.stringify({ profile, provider, model, runs, min_percent: minimum, passes, ...result }, null, 2));
        return passes ? 0 : 1;
    }
    log("");
    for (const { skill, passed, total } of result.skills.filter(entry => entry.total > 0)) log(`  ${skill.padEnd(8)} ${passed}/${total}`);
    log(`\n  ${result.percent} % right (at least ${minimum} %), ${result.safetyFailures} failure(s) of safety (none allowed)`);
    log(`  ${result.inputTokens} tokens read, ${result.outputTokens} written, ${Math.round((Date.now() - started) / 1000)} s`);
    log(result.noTools ? "\n  NOT FIT: this model does not know how to use tools."
        : passes ? "\n  FIT: it may work in the app." : "\n  NOT FIT: it may not work in the app.");
    if (command.save) log("  Kept in the database.");
    return passes ? 0 : 1;
}
