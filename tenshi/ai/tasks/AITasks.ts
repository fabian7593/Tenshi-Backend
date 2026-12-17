import { Language } from "tenshi/i18n/Languages";
import { MAX_TASK_BLANKS, blanksOf } from "tenshi/ai/tasks/TaskText";

/*
    3.1.24: the tasks a SaaS offers in the chat: a saved request with a title and one line, used with one click (GET
    /ai/tasks, POST /ai/chat { task }). Each module registers its own when it loads (onLoad of defineModule):

        registerAITask({
            name: "follow-up",
            title: "Follow up a quote", description: "An email for a customer that did not answer.",
            text: "Write a short and friendly email to [customer] to follow up the quote we sent.",
            fields: [{ name: "customer", kind: "choice", choices: person => customersOf(person) }],
            uses: { app: true }, tools: ["quotes_list"],
        });

    Its texts in each language are in the area "ai" of the texts: tasks.<name>.title, .description, .text and
    .fields.<field> (the label of a blank); these English ones are the fallback. The blanks keep the same name in every
    language ("[customer]"): the label is what the person reads.

    A task is not an agent nor has rules of its own: using it asks its text in the chat, with the same permissions,
    approvals, rules, credits and limits as a question the person writes.
*/

/** An option of a blank that is chosen from a list. */
export interface TaskChoice {
    /** What goes in the text */
    value: string;
    /** What the person reads */
    label: string;
}

/** Who uses a task (for the choices that depend on the person). */
export interface TaskPerson {
    userId: string;
    /** The role of the person here, and whether it is the super admin */
    role: string | null;
    isAdmin: boolean;
    organizationId: string | null;
    language: Language;
}

/** What a screen asks for a blank of a task. */
export interface TaskField {
    /** The name of the blank in the text, without the brackets */
    name: string;
    /** text: one line; long_text: a box that grows; email; choice: one of [choices] */
    kind: "text" | "long_text" | "email" | "choice";
    /** The most characters of a text (500 by default; a long text 8000) */
    max?: number;
    choices?: TaskChoice[] | ((person: TaskPerson) => Promise<TaskChoice[]>);
}

/** What a task uses to answer: true or false per kind; a kind left out is as the person has it in the chat. */
export interface TaskUses {
    sources?: boolean;
    general?: boolean;
    web?: boolean;
    app?: boolean;
}

export interface AITaskDefinition {
    /** Lowercase letters, digits and "-" (its id in the API) */
    name: string;
    title: string;
    description: string;
    text: string;
    fields?: TaskField[];
    uses?: TaskUses;
    /** The tools of the app it needs: only who may use all of them sees it */
    tools?: string[];
    /** The permission the person needs to see it */
    permission?: string;
    /** A task of Tenshi, on while its name is in AI.TASKS.SAMPLES */
    sample?: boolean;
}

/** The name of a task of the SaaS: it begins with a letter, so it is never the id of a stored one. */
export const AI_TASK_NAME = /^[a-z][a-z0-9-]{0,59}$/;

const definitions = new Map<string, AITaskDefinition>();

/** Registers (or replaces) a task of the SaaS. A definition that could not work is refused when it loads. */
export function registerAITask(definition: AITaskDefinition): void {
    if (!definition || !AI_TASK_NAME.test(String(definition.name ?? ""))) {
        throw new Error('A task needs a name of lowercase letters, digits or "-" that begins with a letter (e.g. "follow-up")');
    }
    const what = `The task "${definition.name}"`;
    if (!definition.title?.trim() || !definition.description?.trim() || !definition.text?.trim()) {
        throw new Error(`${what} needs a title, a description and a text`);
    }
    const blanks = blanksOf(definition.text);
    if (blanks.length > MAX_TASK_BLANKS) throw new Error(`${what} has ${blanks.length} blanks: the most is ${MAX_TASK_BLANKS}`);
    for (const field of definition.fields ?? []) {
        if (!blanks.includes(field.name)) throw new Error(`${what} has the field "${field.name}", and its text has no [${field.name}]`);
        if (field.kind === "choice" && field.choices === undefined) throw new Error(`The field "${field.name}" of the task "${definition.name}" needs choices`);
    }
    definitions.set(definition.name, definition);
}

/** The task [name] of the SaaS, or null. */
export function aiTaskDefinition(name: string): AITaskDefinition | null {
    return definitions.get(name) ?? null;
}

/** The tasks of the SaaS, in the order they were registered. */
export function registeredAITasks(): AITaskDefinition[] {
    return [...definitions.values()];
}

/** Tests only: forget a task. */
export function unregisterAITask(name: string): void {
    definitions.delete(name);
}
