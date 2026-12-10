import { withTransaction } from "tenshi/persistance/Transaction";
import { PreferenceRegistry, preferenceRegistry, channelAllowed, checkPreference } from "tenshi/preferences/PreferenceRegistry";
import { PreferenceRepository } from "tenshi/preferences/PreferenceRepository";
import { RuleError } from "@TenshiJS/errors/RuleError";

/** A preference that is not registered, or a value that does not fit. */
export class PreferenceError extends RuleError<"unknown" | "invalid"> {}

/*
    The preferences of a user: what GET /me/preferences answers (every key, the stored value or the
    default) and what PUT /me/preferences saves. A PUT checks every key first and then saves them all
    in one transaction (all or nothing). null sets a key back to its default.
*/
export class PreferenceService {
    constructor(private readonly repository: PreferenceRepository = new PreferenceRepository(),
                private readonly registry: PreferenceRegistry = preferenceRegistry) {}

    /** Every registered key with the value of the user (or the default; the language: the one of its account, users.language). */
    async getAll(userId: string): Promise<Record<string, unknown>> {
        const stored = await this.repository.storedValues(userId);
        const values: Record<string, unknown> = {};
        for (const definition of this.registry.list()) {
            values[definition.key] = definition.key in stored ? stored[definition.key] : definition.defaultValue();
        }
        const language = this.registry.get("language");
        if (language && !("language" in stored)) {
            // The language the account was created with (the one of the browser), when it is still an active one
            const check = checkPreference(language, await this.repository.accountLanguage(userId));
            if (check.ok) values.language = check.value;
        }
        return values;
    }

    /** Saves [changes] ({ key: value | null }) and answers every value after the change. */
    async update(userId: string, changes: unknown): Promise<Record<string, unknown>> {
        if (changes === null || typeof changes !== "object" || Array.isArray(changes) || Object.keys(changes).length === 0) {
            throw new PreferenceError("invalid", 'Send an object with the preferences to change: { "theme": "dark" }');
        }
        const writes: Array<{ key: string; value: unknown | null }> = [];
        for (const [key, value] of Object.entries(changes as Record<string, unknown>)) {
            const definition = this.registry.get(key);
            if (!definition) throw new PreferenceError("unknown", `Unknown preference "${key.slice(0, 60)}"`);
            if (value === null) {
                writes.push({ key, value: null });
                continue;
            }
            const check = checkPreference(definition, value);
            if (!check.ok) throw new PreferenceError("invalid", check.problem);
            writes.push({ key, value: check.value });
        }
        await withTransaction(async (manager) => {
            for (const write of writes) {
                if (write.value === null) await this.repository.removeKey(userId, write.key, manager);
                else await this.repository.upsert(userId, write.key, write.value, manager);
                // One language per account: the preference and users.language always agree
                if (write.key === "language") {
                    const language = write.value ?? this.registry.get("language")?.defaultValue();
                    if (typeof language === "string") await this.repository.setAccountLanguage(userId, language, manager);
                }
            }
        });
        return this.getAll(userId);
    }

    /** What the front end needs to draw the settings page (type, values, default of each key). */
    definitions() {
        return this.registry.describe();
    }

    /** Whether the user lets the notification [code] use [channel] ("email", "in_app"). */
    async allowsChannel(userId: string, code: string, channel: string): Promise<boolean> {
        const stored = await this.repository.storedValues(userId);
        return channelAllowed(stored.notification_channels as Record<string, string[]> | undefined, code, channel);
    }

    /** The language the user chose, or null when it never chose one. */
    async languageOf(userId: string): Promise<string | null> {
        const stored = await this.repository.storedValues(userId);
        return typeof stored.language === "string" ? stored.language : null;
    }
}
