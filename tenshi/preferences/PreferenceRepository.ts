import { EntityManager } from "typeorm";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { UserPreference } from "tenshi/entity/UserPreference";
import { moduleRegistry } from "tenshi/modules/ModuleRegistry";

/** The SQL of user_preferences (one row per user and key, the value as JSON). */
export class PreferenceRepository extends GenericRepository {

    constructor() {
        super(UserPreference);
    }

    /**
     * The stored values of a user: { key: value } (only the keys the user changed). None while the module preferences is off: there is
     * no table to read, and who asks (every notice does) goes on with the defaults.
     */
    async storedValues(userId: string): Promise<Record<string, unknown>> {
        if (!moduleRegistry.isActive("preferences")) return {};
        const manager = await this.getEntityManager();
        const rows = await manager.find(UserPreference, { where: { user_id: userId } });
        const values: Record<string, unknown> = {};
        for (const row of rows) {
            try {
                values[row.pref_key] = JSON.parse(row.value);
            } catch {
                // A row written by hand that is not JSON: the default is used
            }
        }
        return values;
    }

    /** Writes one value (insert or replace, atomic thanks to the unique (user_id, pref_key)). */
    async upsert(userId: string, key: string, value: unknown, manager?: EntityManager): Promise<void> {
        const target = manager ?? await this.getEntityManager();
        const now = new Date();
        await target.query(
            "INSERT INTO user_preferences (user_id, pref_key, value, created_date, updated_date) VALUES (?, ?, ?, ?, ?) " +
            "ON DUPLICATE KEY UPDATE value = VALUES(value), updated_date = VALUES(updated_date)",
            [userId, key, JSON.stringify(value), now, now]);
    }

    /** Changes the value of [key] only when the user has one stored (a key the user never chose stays at its default). */
    async replaceStored(userId: string, key: string, value: unknown): Promise<void> {
        const target = await this.getEntityManager();
        await target.query("UPDATE user_preferences SET value = ?, updated_date = ? WHERE user_id = ? AND pref_key = ?", [JSON.stringify(value), new Date(), userId, key]);
    }

    /** The language of the account (users.language), or null. */
    async accountLanguage(userId: string): Promise<string | null> {
        const target = await this.getEntityManager();
        const rows: Array<{ language: string | null }> = await target.query("SELECT language FROM users WHERE id = ? LIMIT 1", [userId]);
        return rows[0]?.language ?? null;
    }

    /** Copies the language preference to users.language (the account has one language, whatever module reads it). */
    async setAccountLanguage(userId: string, language: string, manager?: EntityManager): Promise<void> {
        const target = manager ?? await this.getEntityManager();
        await target.query("UPDATE users SET language = ? WHERE id = ?", [language, userId]);
    }

    /** Back to the default: the row goes away. */
    async removeKey(userId: string, key: string, manager?: EntityManager): Promise<void> {
        const target = manager ?? await this.getEntityManager();
        await target.query("DELETE FROM user_preferences WHERE user_id = ? AND pref_key = ?", [userId, key]);
    }
}
