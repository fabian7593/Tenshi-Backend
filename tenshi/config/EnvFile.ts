import fs from "fs";
import path from "path";

/*
    The .env file of a project (written by npm run tenshi init, edited by the person who owns the project).

    It holds the secrets as TENSHI_* variables (TENSHI_DB_PASSWORD, TENSHI_JWT_MAIN_SECRET...): the
    ConfigManager applies them over tenshi-config.json. It is never committed (.gitignore) and it is not read
    by the tests (NODE_ENV=test), which take their database from TENSHI_ENV_FILE instead.
*/

/** The name of the file, next to tenshi-config.json. */
export const ENV_FILE_NAME = ".env";

/** KEY=VALUE lines (comments with #, optional "export", optional quotes). Lines that are not an assignment are ignored. */
export function parseEnvText(text: string): Record<string, string> {
    const values: Record<string, string> = {};
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line === "" || line.startsWith("#")) continue;
        const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
        if (!match) continue;
        let value = match[2].trim();
        if ((value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
            (value.startsWith("'") && value.endsWith("'") && value.length >= 2)) {
            value = value.slice(1, -1);
        }
        values[match[1]] = value;
    }
    return values;
}

/** One line of the file: the value is quoted when it has spaces, quotes or a # (parseEnvText reads it back). */
export function formatEnvLine(name: string, value: string): string {
    if (/[\s"'#]/.test(value) && !value.includes('"')) return `${name}="${value}"`;
    if (/[\s"'#]/.test(value)) return `${name}='${value}'`;
    return `${name}=${value}`;
}

/**
 * Loads the .env file of [dir] into [env]. A variable that is already set wins (the environment of the
 * process is stronger than the file). An empty line (TENSHI_DB_PASSWORD=) is skipped, so the value written in
 * the tenshi-config file is used: the secrets may live in .env (recommended) or in the configuration file.
 * Returns the names that were set (never their values).
 */
export function loadEnvFile(dir: string, env: NodeJS.ProcessEnv = process.env): string[] {
    const file = path.join(dir, ENV_FILE_NAME);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return [];
    const applied: string[] = [];
    for (const [name, value] of Object.entries(parseEnvText(fs.readFileSync(file, "utf8")))) {
        if (value.trim() === "") continue;
        if (env[name] === undefined) {
            env[name] = value;
            applied.push(name);
        }
    }
    return applied;
}
