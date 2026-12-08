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
 * The short names of the database that the file of the tests uses (DB_HOST...) and the variable of Tenshi each one stands for, so a
 * single file serves the tests and the commands (setup, migrations, doctor...) that work on the same database.
 */
const DATABASE_ALIASES: Readonly<Record<string, string>> = {
    DB_TYPE: "TENSHI_DB_TYPE",
    DB_HOST: "TENSHI_DB_HOST",
    DB_PORT: "TENSHI_DB_PORT",
    DB_USER: "TENSHI_DB_USER",
    DB_PASSWORD: "TENSHI_DB_PASSWORD",
    DB_NAME: "TENSHI_DB_NAME",
};

/** Puts the values of [values] into [env] without replacing a variable that is set. Returns the names that were set. */
function applyValues(values: Record<string, string>, env: NodeJS.ProcessEnv): string[] {
    const applied: string[] = [];
    for (const [name, value] of Object.entries(values)) {
        if (value.trim() === "") continue;
        if (env[name] === undefined) {
            env[name] = value;
            applied.push(name);
        }
    }
    return applied;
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
    return applyValues(parseEnvText(fs.readFileSync(file, "utf8")), env);
}

/**
 * The file named by TENSHI_ENV_FILE (a KEY=VALUE file anywhere, for example the one of a test database): its TENSHI_* variables are
 * set in [env] (and the short DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME and DB_TYPE of the file of the tests stand for the
 * TENSHI_DB_* ones). A variable already set wins. It is read by the server and by every command, before the .env of the project.
 * Nothing is done when the variable is not set; when it points to a file that is not there it throws, because going on would
 * run the command on the database of the configuration file instead of the one that was asked for. Returns the names set.
 */
export function loadNamedEnvFile(env: NodeJS.ProcessEnv = process.env): string[] {
    const named = (env.TENSHI_ENV_FILE ?? "").trim();
    if (named === "") return [];
    const file = path.resolve(named);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        throw new Error(`TENSHI_ENV_FILE points to a file that does not exist: ${file}`);
    }
    const values = parseEnvText(fs.readFileSync(file, "utf8"));
    const wanted: Record<string, string> = {};
    for (const [name, value] of Object.entries(values)) {
        if (name.startsWith("TENSHI_") && name !== "TENSHI_ENV_FILE") wanted[name] = value;
    }
    for (const [short, full] of Object.entries(DATABASE_ALIASES)) {
        if (values[short] !== undefined && wanted[full] === undefined) wanted[full] = values[short];
    }
    return applyValues(wanted, env);
}

/** What the server and the commands read before the configuration is applied: the file of TENSHI_ENV_FILE, then the .env next to the configuration file. */
export function loadEnvironment(dir: string, env: NodeJS.ProcessEnv = process.env): string[] {
    return [...loadNamedEnvFile(env), ...loadEnvFile(dir, env)];
}
