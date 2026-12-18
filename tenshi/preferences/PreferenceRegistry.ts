import ConfigManager from "tenshi/config/ConfigManager";
import { resolveLanguage } from "tenshi/i18n/Languages";
import { topicKey, topicOf } from "tenshi/preferences/NoticeTopics";

/*
    The preferences a user may set (GET / PUT /me/preferences), each one with its type, its allowed
    values and its default. A key that is not registered is refused: the API never stores arbitrary
    data. The application adds its own keys:

        registerPreference({
            key: "weekly_digest", type: "boolean", description: "Receive a summary every Monday",
            defaultValue: () => true,
        });

    Built in:
      language                one of PREFERENCES.LANGUAGES (default SERVER.DEFAULT_LANGUAGE); saving it also updates
                              users.language, so the account has one language (see tenshi/i18n/PersonLanguage.ts)
      theme                   one of PREFERENCES.THEMES (default the first one)
      notification_channels   per notification code, the channels it may use:
                              { "WELCOME": ["in_app"], "topic.payments": ["in_app"], "*": ["email", "in_app"] }
                              (a code; then its topic, NoticeTopics.ts; then "*", every other one). The channels a topic
                              has fixed are always on, whatever is stored.
*/

export type PreferenceType = "enum" | "boolean" | "string" | "channels";

/** The channels a notification can use (see tenshi/builtin/notification/utils/NotificationUtils.ts). */
export const NOTIFICATION_CHANNELS: ReadonlyArray<string> = Object.freeze(["email", "in_app"]);

export interface PreferenceDefinition {
    key: string;
    type: PreferenceType;
    description: string;
    defaultValue: () => unknown;
    /** enum: the allowed values (read on every check: they can come from the configuration) */
    values?: () => string[];
    /** string: the longest text (default 200) */
    maxLength?: number;
    /** Turns a value into its canonical form before the check ("pt_br" -> "pt-BR"); what it returns is what is saved */
    normalize?: (value: unknown) => unknown;
}

/** The result of checking one value. */
export type PreferenceCheck = { ok: true; value: unknown } | { ok: false; problem: string };

/** Whether [value] fits [definition]. */
export function checkPreference(definition: PreferenceDefinition, given: unknown): PreferenceCheck {
    const value = definition.normalize ? definition.normalize(given) : given;
    const refuse = (problem: string): PreferenceCheck => ({ ok: false, problem: `${definition.key}: ${problem}` });
    switch (definition.type) {
        case "boolean":
            return typeof value === "boolean" ? { ok: true, value } : refuse("must be true or false");
        case "enum": {
            const values = definition.values?.() ?? [];
            return typeof value === "string" && values.includes(value) ? { ok: true, value } : refuse(`must be one of ${values.join(", ")}`);
        }
        case "string": {
            const max = definition.maxLength ?? 200;
            return typeof value === "string" && value.length <= max ? { ok: true, value } : refuse(`must be a text of at most ${max} characters`);
        }
        default:
            return checkChannels(value, refuse);
    }
}

/** notification_channels: { "<code or *>": ["email" | "in_app", ...] } */
function checkChannels(value: unknown, refuse: (problem: string) => PreferenceCheck): PreferenceCheck {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
        return refuse('must be an object: { "<notification code or *>": ["email", "in_app"] }');
    }
    const clean: Record<string, string[]> = {};
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 100) return refuse("has more than 100 notification codes");
    for (const [code, channels] of entries) {
        if (!/^(\*|[A-Za-z0-9_.-]{1,100})$/.test(code)) return refuse(`"${code.slice(0, 40)}" is not a notification code`);
        if (!Array.isArray(channels) || channels.some(channel => !NOTIFICATION_CHANNELS.includes(channel as string))) {
            return refuse(`the channels of ${code} must be a list of ${NOTIFICATION_CHANNELS.join(", ")}`);
        }
        clean[code] = [...new Set(channels as string[])];
    }
    return { ok: true, value: clean };
}

export class PreferenceRegistry {
    private readonly definitions = new Map<string, PreferenceDefinition>();

    /** Adds (or replaces) a preference. */
    register(definition: PreferenceDefinition): void {
        if (!/^[a-z][a-z0-9_]{0,99}$/.test(definition?.key ?? "")) {
            throw new Error("A preference key must be lower case letters, digits and _ (starting with a letter, at most 100)");
        }
        this.definitions.set(definition.key, definition);
    }

    get(key: string): PreferenceDefinition | null {
        return this.definitions.get(key) ?? null;
    }

    list(): PreferenceDefinition[] {
        return [...this.definitions.values()];
    }

    /** What the front end needs to draw the settings page. */
    describe(): Array<{ key: string; type: PreferenceType; description: string; default: unknown; values?: string[] }> {
        return this.list().map(definition => ({
            key: definition.key, type: definition.type, description: definition.description, default: definition.defaultValue(),
            ...(definition.type === "enum" ? { values: definition.values?.() ?? [] } : {}),
            ...(definition.type === "channels" ? { values: [...NOTIFICATION_CHANNELS] } : {}),
        }));
    }
}

const config = () => ConfigManager.getInstance().getConfig();

/** The registry of the application, with the built-in keys. */
export const preferenceRegistry = new PreferenceRegistry();

preferenceRegistry.register({
    key: "language", type: "enum", description: "Language of the emails and of the front end",
    // Any form of a language tag is accepted ("pt", "pt_BR", "zh-Hans"): it is saved as its supported code
    normalize: value => resolveLanguage(value) ?? value,
    values: () => config().PREFERENCES.LANGUAGES,
    defaultValue: () => (config().PREFERENCES.LANGUAGES.includes(config().SERVER.DEFAULT_LANGUAGE)
        ? config().SERVER.DEFAULT_LANGUAGE : config().PREFERENCES.LANGUAGES[0]),
});
preferenceRegistry.register({
    key: "theme", type: "enum", description: "Color theme of the front end",
    values: () => config().PREFERENCES.THEMES,
    defaultValue: () => config().PREFERENCES.THEMES[0],
});
preferenceRegistry.register({
    key: "notification_channels", type: "channels",
    description: 'Channels of each kind of notification ({ "WELCOME": ["in_app"] }; "*" = every other kind). Empty = all the channels of each notification',
    defaultValue: () => ({}),
});

export function registerPreference(definition: PreferenceDefinition): void {
    preferenceRegistry.register(definition);
}

/** Whether the channels preference [channels] lets [code] use [channel]: what the person chose for the code, else for its topic, else for all of them. */
export function channelAllowed(channels: Record<string, string[]> | null | undefined, code: string, channel: string): boolean {
    const topic = topicOf(code);
    if ((topic.fixed as readonly string[]).includes(channel)) return true;
    const list = channels?.[code] ?? channels?.[topicKey(topic)] ?? channels?.["*"];
    return list === undefined ? true : list.includes(channel);
}
