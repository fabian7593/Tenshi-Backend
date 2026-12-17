import { config } from "@TenshiJS/index";
import { AI_KNOWLEDGE_KINDS } from "@TenshiJS/config/ConfigManager";
import { MAX_TASK_BLANKS, blanksOf } from "@TenshiJS/ai/tasks/TaskText";
import { TaskUses } from "@TenshiJS/ai/tasks/AITasks";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";

/*
    3.1.24: the bodies of /ai/tasks and the "task" of POST /ai/chat.
*/

export const TASK_LIMITS = { title: 80, description: 160, text: 4000, blanks: MAX_TASK_BLANKS, roles: 50 } as const;

/** Whose a task is: of the company, or of the person. */
export const TASK_SCOPES = ["space", "person"] as const;
export type TaskScope = typeof TASK_SCOPES[number];

/** What a person writes of a task. */
export interface TaskInput {
    scope: TaskScope;
    title: string;
    description: string;
    text: string;
    uses: TaskUses | null;
    /** The codes of the roles that see it (null: everybody) */
    roles: string[] | null;
    /** null: not sent */
    sharedWithClients: boolean | null;
}

/** 3.1.24: the task a question uses instead of a message: { id, values? }. */
export interface TaskRequest {
    id: string;
    values: Record<string, unknown>;
}

function text(body: any, field: "title" | "description" | "text", required: boolean): string {
    const raw = body?.[field];
    if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) {
        if (required) throw AIRequestError.invalid(`"${field}" is required`, field, "required");
        return "";
    }
    if (typeof raw !== "string") throw AIRequestError.invalid(`"${field}" must be a text`, field, "invalid");
    const value = raw.replace(/\r\n/g, "\n").trim();
    const max = TASK_LIMITS[field];
    if (value.length > max) throw AIRequestError.invalid(`"${field}" must have at most ${max} characters`, field, "too_long", { max });
    return field === "text" ? value : value.replace(/\s+/g, " ");
}

function readUses(raw: unknown): TaskUses | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "object" || Array.isArray(raw)) throw AIRequestError.invalid('"uses" must be { sources?, general?, web?, app? }', "uses", "invalid");
    const uses: TaskUses = {};
    for (const kind of AI_KNOWLEDGE_KINDS) {
        const value = (raw as Record<string, unknown>)[kind];
        if (value === undefined || value === null) continue;
        if (typeof value !== "boolean") throw AIRequestError.invalid(`"uses.${kind}" must be true or false`, "uses", "invalid");
        uses[kind] = value;
    }
    const kinds = Object.values(uses);
    if (kinds.length === 0) return null;
    // All of them off: there would be nothing to answer with
    if (kinds.length === AI_KNOWLEDGE_KINDS.length && !kinds.includes(true)) {
        throw AIRequestError.invalid("The task uses nothing to answer with", "uses", "invalid");
    }
    return uses;
}

function readRoles(raw: unknown): string[] | null {
    if (raw === undefined || raw === null) return null;
    if (!Array.isArray(raw) || raw.some(code => typeof code !== "string" || code.trim() === "")) {
        throw AIRequestError.invalid('"roles" must be a list of role codes (null: everybody)', "roles", "invalid");
    }
    const codes = [...new Set(raw.map(code => String(code).trim()))];
    if (codes.length === 0) throw AIRequestError.invalid("Choose at least one role", "roles", "required");
    if (codes.length > TASK_LIMITS.roles) throw AIRequestError.invalid(`At most ${TASK_LIMITS.roles} roles`, "roles", "too_long", { max: TASK_LIMITS.roles });
    return codes;
}

/** The body of POST /ai/tasks and PUT /ai/tasks/:id { scope, title, description?, text, uses?, roles?, shared_with_clients? }. */
export function readTaskInput(body: any): TaskInput {
    const scope = body?.scope;
    if (!(TASK_SCOPES as readonly unknown[]).includes(scope)) {
        throw AIRequestError.invalid('"scope" must be space (of the company) or person (mine)', "scope", scope === undefined || scope === null ? "required" : "invalid");
    }
    const input: TaskInput = {
        scope, title: text(body, "title", true), description: text(body, "description", false), text: text(body, "text", true),
        uses: readUses(body?.uses), roles: readRoles(body?.roles), sharedWithClients: null,
    };
    const blanks = blanksOf(input.text);
    if (blanks.length > TASK_LIMITS.blanks) {
        throw AIRequestError.invalid(`A task has at most ${TASK_LIMITS.blanks} blanks between brackets (this one has ${blanks.length})`, "text", "out_of_range",
            { min: 0, max: TASK_LIMITS.blanks });
    }
    const shared = body?.shared_with_clients;
    if (shared !== undefined && shared !== null) {
        if (typeof shared !== "boolean") throw AIRequestError.invalid('"shared_with_clients" must be true or false', "shared_with_clients", "invalid");
        input.sharedWithClients = shared;
    }
    if (scope === "person" && (input.roles !== null || input.sharedWithClients !== null)) {
        throw AIRequestError.invalid("Only a task of the company has roles or is shared", input.roles !== null ? "roles" : "shared_with_clients", "invalid");
    }
    return input;
}

/** The "task" of POST /ai/chat, or null when the question is a message. */
export function readTaskRequest(body: any): TaskRequest | null {
    const raw = body?.task;
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "object" || Array.isArray(raw) || (typeof raw.id !== "string" && typeof raw.id !== "number") || String(raw.id).trim() === "") {
        throw AIRequestError.invalid('"task" must be { id, values? }', "task", "invalid");
    }
    if (body?.message !== undefined && body?.message !== null && body?.message !== "") {
        throw AIRequestError.invalid('Send "message" or "task", not both', "message", "invalid");
    }
    const values = raw.values ?? {};
    if (typeof values !== "object" || Array.isArray(values)) throw AIRequestError.invalid('"task.values" must be { blank: value }', "task", "invalid");
    return { id: String(raw.id).trim().slice(0, 60), values };
}

/** The most tasks a person and a company keep (AI.TASKS). */
export function taskCaps(): Record<TaskScope, number> {
    return { space: config.AI.TASKS.MAX_COMPANY, person: config.AI.TASKS.MAX_PERSON };
}
