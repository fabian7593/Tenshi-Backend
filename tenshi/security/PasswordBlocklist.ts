/*
    The list of forbidden passwords of AUTH.PASSWORD_POLICY. Tenshi ships NO list: it only has the mechanism.

    Two ways to fill it (a project may use both):
      1. AUTH.PASSWORD_POLICY.BLOCKLIST_FILE: a text file with one password per line ("#" starts a comment).
      2. registerPasswordBlocklist(): a project object that answers isBlocked(password), for example one that
         asks a service of leaked passwords. The core never calls the network by itself.

    A password is compared in lower case, as it is and also without the symbols and digits it ends with, so with
    "password" in the list "Password123!" is refused too. The passwords of the list are never written to a log.
*/
import fs from "fs";
import { AppConfig, resolveAppFile } from "tenshi/config/ConfigManager";

/** The biggest file accepted (it is loaded in memory once). */
export const BLOCKLIST_MAX_BYTES = 20 * 1024 * 1024;

/** What a project registers to refuse passwords with its own source (a service, a database). */
export interface PasswordBlocklist {
    /** true when [password] must be refused. A failure (it throws) is not a refusal: the caller decides. */
    isBlocked(password: string): Promise<boolean>;
}

let provider: PasswordBlocklist | null = null;

/** Registers the blocklist of the project (null removes it). */
export function registerPasswordBlocklist(blocklist: PasswordBlocklist | null): void {
    provider = blocklist;
}

export function passwordBlocklistProvider(): PasswordBlocklist | null {
    return provider;
}

/** The words of the loaded files by resolved path (null = the file could not be read: it was reported once). */
const loaded = new Map<string, Set<string> | null>();

/** Forgets the loaded files: the next check reads them again (the configuration changed, or a test). */
export function clearPasswordBlocklistCache(): void {
    loaded.clear();
}

/** The forms of a password that are looked up: lower case, without its last symbols, without its last digits and symbols. */
export function blocklistForms(password: string): string[] {
    const lower = password.normalize("NFC").toLowerCase();
    const withoutSymbols = lower.replace(/[^\p{L}\p{M}\p{Nd}]+$/u, "");
    const withoutDigits = lower.replace(/[^\p{L}\p{M}]+$/u, "");
    return Array.from(new Set([lower, withoutSymbols, withoutDigits])).filter(form => form !== "");
}

/** Why the file of [config] cannot be used (names only, never the path), or null when it is fine or there is none. */
export function blocklistFileProblem(config: AppConfig): string | null {
    const file = config.AUTH?.PASSWORD_POLICY?.BLOCKLIST_FILE;
    if (file === null || file === undefined || file === "") return null;
    const key = "AUTH.PASSWORD_POLICY.BLOCKLIST_FILE";
    try {
        const resolved = resolveAppFile(file);
        const stat = fs.statSync(resolved);
        if (!stat.isFile()) return `${key} is not a file`;
        if (stat.size > BLOCKLIST_MAX_BYTES) return `${key} is bigger than ${BLOCKLIST_MAX_BYTES / (1024 * 1024)} MB`;
        fs.accessSync(resolved, fs.constants.R_OK);
        return null;
    } catch (error: any) {
        return error?.code === "ENOENT" ? `${key} does not exist` : `${key} cannot be read`;
    }
}

/** The words of the file of [config] (read once), or null when there is no file or it cannot be read. */
function wordsOf(config: AppConfig): Set<string> | null {
    const file = config.AUTH?.PASSWORD_POLICY?.BLOCKLIST_FILE;
    if (file === null || file === undefined || file === "") return null;
    const resolved = resolveAppFile(file);
    if (loaded.has(resolved)) return loaded.get(resolved) ?? null;

    const problem = blocklistFileProblem(config);
    if (problem !== null) {
        // The startup guard and "config check" refuse this; if it happens later, the list is off and the log says it (once)
        // The logger reads the configuration of the running application when it loads: "config check" must not load it
        require("tenshi/utils/logger").default("ERROR", `The password blocklist is not used: ${problem}`);
        loaded.set(resolved, null);
        return null;
    }
    const words = new Set<string>();
    for (const line of fs.readFileSync(resolved, "utf8").split(/\r?\n/)) {
        const word = line.trim();
        if (word !== "" && !word.startsWith("#")) words.add(word.normalize("NFC").toLowerCase());
    }
    loaded.set(resolved, words);
    return words;
}

/** true when the file of [config] has the password (in any of its forms). false when there is no usable file. */
export function isInBlocklistFile(password: string, config: AppConfig): boolean {
    const words = wordsOf(config);
    return words !== null && blocklistForms(password).some(form => words.has(form));
}

/** true when the password list can refuse something: a file is set or a project registered its own. */
export function blocksCommonPasswords(config: AppConfig): boolean {
    const file = config.AUTH?.PASSWORD_POLICY?.BLOCKLIST_FILE;
    return (file !== null && file !== undefined && file !== "") || provider !== null;
}
