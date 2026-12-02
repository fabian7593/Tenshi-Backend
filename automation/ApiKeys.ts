import fs from 'fs';
import { API_KEY_ID, generateApiKey } from '../tenshi/utils/apiKeyUtils';

/*
    npm run tenshi apikey create --name="Web" [--id=web]     a new key: its value is printed ONCE, only its hash is saved
    npm run tenshi apikey list                                the keys (id, name, on or off), never a value or a hash
    npm run tenshi apikey revoke <id>                         turns a key off (enabled: false); the others are not touched

    The keys live in SERVER.API_KEYS of the configuration file (tenshi-config.json, or the one of TENSHI_ENV): the hash is not
    a secret, the key is, and it is only on the terminal of whoever made it. Give one key to the web and one to each mobile
    app: a key that leaks is revoked alone. The running server reads the change by itself (hot reload).
*/

/** What `apikey create` made. The [key] is shown once and never stored. */
export interface CreatedApiKey {
    id: string;
    name: string;
    key: string;
}

/** An id from a name: "iOS app" -> "ios-app". */
export function idFromName(name: string): string {
    return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
}

function readConfig(file: string): any {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Writes the configuration with the indentation it already had (4 spaces in the file of Tenshi). */
function writeConfig(file: string, config: unknown, original: string): void {
    const indent = /\n( +)"/.exec(original)?.[1].length ?? 4;
    fs.writeFileSync(file, `${JSON.stringify(config, null, indent)}${original.endsWith('\n') ? '\n' : ''}`, 'utf8');
}

/** Makes a key, saves its hash in SERVER.API_KEYS of [file] and returns the key (to print once). */
export function createApiKey(file: string, options: { name?: string; id?: string }): CreatedApiKey {
    const name = (options.name ?? '').trim();
    if (name === '') throw new Error('Give the key a name: npm run tenshi apikey create -- --name="Web"');
    const id = (options.id ?? idFromName(name)).trim();
    if (!API_KEY_ID.test(id)) throw new Error('The id is made of letters, digits, dots, dashes and underscores (up to 64): --id=web');
    const original = fs.readFileSync(file, 'utf8');
    const config = readConfig(file);
    config.SERVER = config.SERVER ?? {};
    const keys: any[] = Array.isArray(config.SERVER.API_KEYS) ? config.SERVER.API_KEYS : [];
    if (keys.some(entry => entry?.id === id)) throw new Error(`There is a key with the id "${id}" already: choose another id (or revoke it)`);
    const made = generateApiKey();
    keys.push({ id, name, hash: made.hash, enabled: true });
    config.SERVER.API_KEYS = keys;
    writeConfig(file, config, original);
    return { id, name, key: made.key };
}

/** The keys of [file]: id, name and whether they work (never a hash or a value). */
export function listApiKeys(file: string): Array<{ id: string; name: string; enabled: boolean }> {
    const keys: any[] = readConfig(file).SERVER?.API_KEYS ?? [];
    return keys.map(entry => ({ id: String(entry?.id ?? ''), name: String(entry?.name ?? ''), enabled: entry?.enabled !== false }));
}

/** Turns the key [id] off. Returns false when it was off already. */
export function revokeApiKey(file: string, id: string): boolean {
    const original = fs.readFileSync(file, 'utf8');
    const config = readConfig(file);
    const entry = (config.SERVER?.API_KEYS ?? []).find((item: any) => item?.id === id);
    if (!entry) throw new Error(`There is no key with the id "${id}" (npm run tenshi apikey list)`);
    if (entry.enabled === false) return false;
    entry.enabled = false;
    writeConfig(file, config, original);
    return true;
}
