/*
    3.1.24, the text of a task: what changes each time it is used goes between brackets.

        "Write an email to [customer] about [reason]"      asks for customer and reason when it is used

    The text is the form: nobody draws one. A value is put as it was written, once: a bracket inside a value is not a
    blank. Not a blank: a number ("[1]", a citation), a mark of a list ("[ ]", "[x]") and the text of a link ("[us](https://...)").
*/

/** The most blanks a task may have: above it, it is a form and not a click. */
export const MAX_TASK_BLANKS = 6;
/** The longest name of a blank. */
export const MAX_BLANK_CHARS = 60;

const BLANK = new RegExp(`\\[([^\\[\\]\\n]{1,${MAX_BLANK_CHARS}})\\](?!\\()`, "g");

function isBlank(name: string): boolean {
    return name !== "" && !/^\d+$/.test(name) && name.toLowerCase() !== "x";
}

/** How two names of a blank are compared: without capitals nor repeated spaces ("[Customer]" is "[customer]"). */
function keyOf(name: string): string {
    return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** The blanks of [text], in their order and without repeats, as the first one was written. */
export function blanksOf(text: string): string[] {
    const found = new Map<string, string>();
    for (const [, raw] of text.matchAll(BLANK)) {
        const name = raw.trim().replace(/\s+/g, " ");
        if (isBlank(name) && !found.has(keyOf(name))) found.set(keyOf(name), name);
    }
    return [...found.values()];
}

/** [text] with each blank replaced by its value of [values] (by name, without capitals); one without a value stays as it is. */
export function fillBlanks(text: string, values: Record<string, string>): string {
    const byKey = new Map(Object.entries(values).map(([name, value]) => [keyOf(name), value]));
    return text.replace(BLANK, (whole, raw: string) => (isBlank(raw.trim()) ? byKey.get(keyOf(raw)) ?? whole : whole));
}

/** The value of the blank [name] in what a person sent (by name, without capitals), or undefined. */
export function valueOfBlank(values: Record<string, unknown>, name: string): unknown {
    const key = keyOf(name);
    const found = Object.keys(values).find(candidate => keyOf(candidate) === key);
    return found === undefined ? undefined : values[found];
}
