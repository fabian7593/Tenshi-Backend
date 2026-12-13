import fs from "fs";
import { marginGuard } from "tenshi/ai/margin/MarginGuard";
import { getMarginService } from "tenshi/ai/margin/MarginService";
import path from "path";
import { isDeepStrictEqual } from "util";
import { EntityManager } from "typeorm";
import { EventContext } from "tenshi/events/TenshiEvents";
import { systemContext } from "tenshi/events/EventContext";
import { withTransaction } from "tenshi/persistance/Transaction";
import { RuleError } from "tenshi/errors/RuleError";
import { secretKeyIn } from "tenshi/config/SecretNames";
import { activeLanguages } from "tenshi/i18n/ActiveLanguages";
import { isSupportedLanguage } from "tenshi/i18n/Languages";

/*
    What a SaaS sells, in one file that has no secrets (plans.json): the plans with their prices, limits and features, the coupons, the
    packs of credits and the price in credits of each action.

        npm run tenshi plans -- export --file=plans.json             writes it from the database
        npm run tenshi plans -- apply  --file=plans.json --dry-run   says what would change
        npm run tenshi plans -- apply  --file=plans.json             changes it, all or nothing (one transaction)

    How it reads the file:
      - a section that is not there is not touched, and a field that is not there keeps the value it has;
      - a list that is there is the whole list (the prices and limits of a plan, the packs on sale). The plans and the coupons are the
        exception: one that is in the database and not in the file stays as it is, and the command says it. "status": "archived"
        retires it;
      - nothing is ever deleted: what is not sold any more is archived (a plan, a price, a coupon) or turned off (a pack), and who
        bought it keeps it;
      - the second run of the same file changes nothing.

    Each module reads its own sections (PlanFilePart): billing the plans and the coupons, credits the packs and the actions. They use
    the parsers and the services of the admin routes, so the rules, the events and the audit are the ones of the API.
*/

/** The sections of the file and the module each one needs. */
const PLAN_FILE_SECTIONS: Readonly<Record<string, string>> = { plans: "billing", coupons: "billing", credit_packs: "credits", credit_actions: "credits" };

/** What the changes of one run share. */
export interface PlanFileRun {
    context: EventContext;
    /** The ids of the plans by their code: a plan created by this run is added, so its prices find it */
    planIds: Map<string, number>;
}

/** One thing that changes: what the person reads, and the work that does it. */
export interface PlanFileChange {
    /** "+" something new, "~" a change, "-" not sold any more */
    sign: "+" | "~" | "-";
    text: string;
    run: (run: PlanFileRun) => Promise<void>;
}

/** What a part found when it compared its sections with the database. Nothing is written yet. */
export interface PlanFileReview {
    changes: PlanFileChange[];
    /** How many things are in the file as they are in the database */
    unchanged: number;
    /** What makes the file impossible: one is enough to write nothing */
    problems: string[];
    /** What the person should know */
    notes: string[];
}

/** Who reads and writes some sections of the file. */
export interface PlanFilePart {
    sections: ReadonlyArray<string>;
    review(file: Record<string, unknown>, manager: EntityManager): Promise<PlanFileReview>;
    export(manager: EntityManager): Promise<Record<string, unknown>>;
}

/** The file cannot be applied: one line for each reason. Nothing was written. */
export class PlanFileError extends Error {
    constructor(readonly problems: string[]) {
        super(problems.join("\n"));
        this.name = "PlanFileError";
    }
}

/** What an apply did, or would do. */
export interface PlanFileResult {
    lines: string[];
    changes: number;
    written: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** A key for people ("_why"): it is never read. */
const isComment = (key: string): boolean => key.startsWith("_") || key === "//" || key === "$schema";

/** A review with nothing in it. */
export const emptyReview = (): PlanFileReview => ({ changes: [], unchanged: 0, problems: [], notes: [] });

/** The objects of the list [name] of [source] (the file, or the plan [where]); null when it does not have it. A wrong one is a problem. */
export function itemsOf(source: Record<string, unknown>, name: string, review: PlanFileReview, where?: string): Array<Record<string, unknown>> | null {
    const items = source[name];
    if (items === undefined) return null;
    if (!Array.isArray(items) || !items.every(isObject)) {
        review.problems.push(`${where !== undefined ? `${where}: ` : ""}${name} must be a list of objects`);
        return null;
    }
    return items;
}

/** Adds a problem for each key of [item] that is not one of [allowed] (a typo would be a limit that never applies). */
export function checkKeys(item: Record<string, unknown>, allowed: ReadonlyArray<string>, where: string, review: PlanFileReview): void {
    const unknown = Object.keys(item).filter(key => !isComment(key) && !allowed.includes(key));
    if (unknown.length > 0) review.problems.push(`${where}: ${unknown.map(key => `"${key.slice(0, 60)}"`).join(", ")} ${unknown.length === 1 ? "is not a key" : "are not keys"} it has (${allowed.join(", ")})`);
}

/** Whether [item] says "status": "archived". Any other status than "active" is a problem. */
export function isArchived(item: Record<string, unknown>, where: string, review: PlanFileReview): boolean {
    if (item.status !== undefined && item.status !== "active" && item.status !== "archived") review.problems.push(`${where}: status must be "active" or "archived"`);
    return item.status === "archived";
}

/**
 * [item] without the texts of the languages that are off: they are not written (the rule of the API) and the person is told. What the
 * database has in those languages stays. A language Tenshi does not have is left there, and the parser refuses it.
 */
export function withoutOffLanguages(item: Record<string, unknown>, where: string, review: PlanFileReview): Record<string, unknown> {
    if (!isObject(item.translations)) return item;
    const active: string[] = activeLanguages();
    const off = Object.keys(item.translations).filter(language => isSupportedLanguage(language) && !active.includes(language));
    if (off.length === 0) return item;
    review.notes.push(`${where}: ${off.join(", ")} ${off.length === 1 ? "is" : "are"} off in PREFERENCES.LANGUAGES, so ${off.length === 1 ? "its" : "their"} texts are not written now (they stay in the file, and the ones the database has stay too)`);
    return { ...item, translations: Object.fromEntries(Object.entries(item.translations).filter(([language]) => !off.includes(language))) };
}

/** Runs [work]; a rule that refuses becomes a problem of [where] and the answer is null. */
export function checked<T>(where: string, review: PlanFileReview, work: () => T): T | null {
    try {
        return work();
    } catch (error) {
        if (!(error instanceof RuleError)) throw error;
        const fields = (error.fieldErrors ?? []).filter(field => !error.message.includes(field.field)).map(field => field.field);
        review.problems.push(`${where}: ${error.message}${fields.length > 0 ? ` [${fields.join(", ")}]` : ""}`);
        return null;
    }
}

/** The fields of [wanted] that were sent and are not as [current] has them. */
export function changedFields<T extends object>(current: Record<string, unknown>, wanted: T): Partial<T> {
    return Object.fromEntries(Object.entries(wanted).filter(([key, value]) => value !== undefined && !isDeepStrictEqual(value, current[key]))) as Partial<T>;
}

/** 'name "Pro" -> "Plus", sort_order 1 -> 2': what changes, for the person. */
export function fieldsText(current: Record<string, unknown>, changes: Record<string, unknown>): string {
    return Object.entries(changes).map(([key, value]) => `${key} ${JSON.stringify(current[key] ?? null)} -> ${JSON.stringify(value)}`).join("; ");
}

/** Reads [file] as a plan file. It cannot hold a secret: it is committed and it is in the hands of an LLM. */
export function readPlanFile(file: string): Record<string, unknown> {
    const name = path.basename(file);
    if (!fs.existsSync(file)) throw new PlanFileError([`The file ${name} does not exist. Make it from the database: npm run tenshi plans -- export --file=${name}`]);
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    } catch (error) {
        throw new PlanFileError([`${name} is not valid JSON: ${(error as Error).message}`]);
    }
    if (!isObject(parsed)) throw new PlanFileError([`${name} must hold one JSON object`]);
    const secret = secretKeyIn(parsed, "", value => typeof value === "string");
    if (secret !== null) throw new PlanFileError([`${name} has the key "${secret}", which looks like a secret: this file never holds one (the keys of the payment providers are written in .env)`]);
    return parsed;
}

/** The sections of [file] nobody reads: a typo, or a module that is off. */
function sectionProblems(file: Record<string, unknown>, parts: PlanFilePart[]): string[] {
    return Object.keys(file).filter(key => !isComment(key)).flatMap(key => {
        const module = PLAN_FILE_SECTIONS[key];
        if (module === undefined) return [`"${key.slice(0, 60)}" is not a section of the file (${Object.keys(PLAN_FILE_SECTIONS).join(", ")})`];
        return parts.some(part => part.sections.includes(key)) ? [] : [`${key} needs the module ${module}: npm run tenshi module enable ${module}, then npm run setup`];
    });
}

/** Compares [file] with the database and, without [dryRun], makes the changes in one transaction. Throws PlanFileError when it cannot. */
export async function applyPlanFile(file: Record<string, unknown>, parts: PlanFilePart[], options: { dryRun?: boolean; context?: EventContext } = {}): Promise<PlanFileResult> {
    const wrong = sectionProblems(file, parts);
    if (wrong.length > 0) throw new PlanFileError(wrong);
    const result = await withTransaction(async (manager) => {
        const reviews: PlanFileReview[] = [];
        for (const part of parts) reviews.push(await part.review(file, manager));
        const problems = reviews.flatMap(review => review.problems);
        if (problems.length > 0) throw new PlanFileError(problems);
        const changes = reviews.flatMap(review => review.changes);
        const run: PlanFileRun = { context: options.context ?? systemContext(), planIds: new Map() };
        if (options.dryRun !== true) {
            // 3.1.2: the file never leaves a plan that gives AI away nor a model below its margin (nothing is written)
            const before = await marginGuard.before(manager);
            for (const change of changes) await change.run(run);
            const losses = await marginGuard.changeProblems(manager, before);
            if (losses.length > 0) throw new PlanFileError(losses);
        }
        const unchanged = reviews.reduce((total, review) => total + review.unchanged, 0);
        return {
            lines: [
                ...changes.map(change => `  ${change.sign} ${change.text}`),
                ...(unchanged > 0 ? [`  = ${unchanged} without changes`] : []),
                ...reviews.flatMap(review => review.notes).map(note => `  note  ${note}`),
            ],
            changes: changes.length,
            written: options.dryRun !== true && changes.length > 0,
        };
    });
    getMarginService().invalidate();
    return result;
}

/** What the database sells now, with the shape of the file. */
export async function exportPlanFile(parts: PlanFilePart[]): Promise<Record<string, unknown>> {
    return withTransaction(async (manager) => {
        const file: Record<string, unknown> = {};
        for (const part of parts) Object.assign(file, await part.export(manager));
        return file;
    });
}

/** What the command prints for a wrong call. */
export const PLANS_USAGE: ReadonlyArray<string> = [
    "Usage: npm run tenshi plans -- apply --file=<plans.json> [--dry-run]",
    "       npm run tenshi plans -- export [--file=<plans.json>] [--force]   (without --file it prints it)",
];

/** A call of the command, read from its arguments. */
export type PlansCommand =
    | { name: "apply"; file: string; dryRun: boolean }
    | { name: "export"; file: string | null; force: boolean };

/** The call in [args], or null when it is wrong. An option that npm kept for itself (the "--" was forgotten) counts too. */
export function parsePlansCommand(args: string[], env: NodeJS.ProcessEnv): PlansCommand | null {
    const [name, ...rest] = args;
    if (rest.some(arg => !/^--(file=.+|dry-run|force)$/.test(arg))) return null;
    const fromNpm = (option: string): string => env[`npm_config_${option}`] ?? "";
    const file = rest.find(arg => arg.startsWith("--file="))?.slice("--file=".length) ?? (fromNpm("file") || null);
    if (name === "apply" && file !== null) return { name, file, dryRun: rest.includes("--dry-run") || fromNpm("dry_run") === "true" };
    if (name === "export") return { name, file, force: rest.includes("--force") || fromNpm("force") === "true" };
    return null;
}

/** Runs [command] with the connection open; [log] prints a line. Returns the exit code. */
export async function runPlansCommand(command: PlansCommand, parts: PlanFilePart[], log: (line: string) => void): Promise<number> {
    try {
        if (command.name === "apply") await runApply(command.file, command.dryRun, parts, log);
        else await runExport(command.file, command.force, parts, log);
        return 0;
    } catch (error) {
        if (!(error instanceof PlanFileError)) throw error;
        error.problems.forEach(problem => log(`  REFUSED  ${problem}`));
        log("Nothing was written.");
        return 1;
    }
}

async function runApply(file: string, dryRun: boolean, parts: PlanFilePart[], log: (line: string) => void): Promise<void> {
    const result = await applyPlanFile(readPlanFile(path.resolve(file)), parts, { dryRun });
    log(`Tenshi plans apply: ${path.basename(file)}`);
    result.lines.forEach(line => log(line));
    if (result.changes === 0) log("Nothing to change.");
    else log(result.written ? `Done: ${result.changes} change(s).` : `Dry run: ${result.changes} change(s), nothing was written.`);
}

async function runExport(file: string | null, force: boolean, parts: PlanFilePart[], log: (line: string) => void): Promise<void> {
    const target = file === null ? null : path.resolve(file);
    if (target !== null && fs.existsSync(target) && !force) {
        throw new PlanFileError([`${path.basename(target)} exists: use another name, or --force to replace it`]);
    }
    const text = `${JSON.stringify(await exportPlanFile(parts), null, 4)}\n`;
    if (target === null) {
        log(text);
        return;
    }
    fs.writeFileSync(target, text, "utf8");
    log(`Written ${path.basename(target)}. Edit it and see what would change: npm run tenshi plans -- apply --file=${file} --dry-run`);
}
