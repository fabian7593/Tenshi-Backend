import { config } from "@TenshiJS/index";
import { AI_KNOWLEDGE_KINDS, AIKnowledgeKind } from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { appToolsFor } from "@TenshiJS/ai/agents/AppTools";
import { AIViewer } from "@TenshiJS/ai/memory/ConversationStore";
import { AITaskDefinition, AI_TASK_NAME, TaskChoice, TaskField, TaskPerson, TaskUses, aiTaskDefinition, registeredAITasks } from "@TenshiJS/ai/tasks/AITasks";
import { blanksOf, fillBlanks, valueOfBlank } from "@TenshiJS/ai/tasks/TaskText";
import { Language } from "@TenshiJS/i18n/Languages";
import { hasText, translate } from "@TenshiJS/i18n/Texts";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import {
    ItemOrigin, ItemRow, authorsOf, companyOfRequest, isAgencyRequest, itemsFor, jsonOf, mayWriteForCompany, rolesOfCompany, spaceOfRequest,
} from "@TenshiJS/builtin/organization/utils/CompanyItems";
import { TASK_LIMITS, TaskInput, TaskRequest, taskCaps } from "@TenshiJS/builtin/ai/dtos/AITaskDTO";
import { KnowledgeRequest, KnowledgeUnavailable, aiKnowledgeService } from "@TenshiJS/builtin/ai/services/AIKnowledgeService";
import { AI_TASKS_PERMISSION } from "@TenshiJS/builtin/ai/utils/AIPermissions";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";

/*
    3.1.24, the tasks in cards (d33): a saved request with a title and one line, used with one click in the chat.

        app       of the SaaS, written in its code (registerAITask), in the language of the person
        company   of the company, written by who has ai.tasks (admin and owner by default), for everybody or some roles
        agency    of the agency of this client workspace, when the agency shares it (read only here)
        mine      of the person, only theirs, in the company where they wrote it

    Using one asks its text in the chat (POST /ai/chat { task: { id, values } }): the server writes it, with the values of its
    blanks, so it goes through the rules, the permissions, the approvals and the credits of any question. What a task says it
    uses (the files, the web, the app...) is a wish: a lock of the company wins.

    Without companies (single mode) there are the ones of the SaaS and the ones of each person.
*/

/** How much of a value the conversation shows beside the title of the task (the whole text is in the question). */
const SHOWN_VALUE_CHARS = 120;
const DEFAULT_MAX: Record<TaskField["kind"], number> = { text: 500, long_text: 8000, email: 254, choice: 500 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COLUMNS = "id, space, scope, user_id, title, description, text, uses, roles, shared_with_clients, updated_by, updated_date";

export type TaskOrigin = ItemOrigin;
/** Why a task cannot be used now (null: it can). */
export type TaskUnavailable = KnowledgeUnavailable | "off";
type ClosedKinds = Record<AIKnowledgeKind, TaskUnavailable | null>;

/** What a question keeps of the task it came from (ai_messages.task). */
export interface TaskUsed {
    id: string;
    title: string;
    values: Array<{ label: string; value: string }>;
}

/** A task ready to be asked. */
export interface PreparedTask {
    message: string;
    use: KnowledgeRequest;
    used: TaskUsed;
    /** 3.1.25: only the text of the app or of the company, without anything of the person: the topic is not checked again */
    ownText: boolean;
}

interface TaskRow extends ItemRow {
    title: string;
    description: string;
    text: string;
    uses: string | null;
    shared_with_clients: number | boolean;
    updated_date: Date;
}

/** A blank as a screen asks for it. */
interface FieldView {
    name: string;
    label: string;
    placeholder: string | null;
    kind: TaskField["kind"];
    max: number;
    choices: TaskChoice[] | null;
}

/** A task found for a person, before it is shown or used. */
interface FoundTask {
    id: string;
    origin: TaskOrigin;
    title: string;
    description: string;
    text: string;
    fields: FieldView[];
    uses: TaskUses | null;
    row: TaskRow | null;
}

/** The blanks of a task a person wrote: any of them may be long, so each one is a box that grows. */
function writtenFields(text: string): FieldView[] {
    return blanksOf(text).map(name => ({ name, label: name, placeholder: null, kind: "long_text", max: DEFAULT_MAX.long_text, choices: null }));
}

export class AITaskService {
    /** Whether [viewer] writes the tasks of the company here (never without companies). */
    mayManage(viewer: AIViewer): Promise<boolean> {
        return mayWriteForCompany(viewer, AI_TASKS_PERMISSION);
    }

    private personOf(viewer: AIViewer, language: Language): TaskPerson {
        return { userId: viewer.userId, role: viewer.role ?? null, isAdmin: viewer.isAdmin, organizationId: companyOfRequest(), language };
    }

    /** The tasks written here that [viewer] sees: theirs, the ones of the company for their role and the ones of the agency. */
    private async rowsFor(viewer: AIViewer): Promise<Array<{ row: TaskRow; origin: TaskOrigin }>> {
        return itemsFor<TaskRow>("ai_tasks", COLUMNS, viewer, await this.mayManage(viewer));
    }

    private writtenTask(row: TaskRow, origin: TaskOrigin): FoundTask {
        return { id: String(row.id), origin, title: row.title, description: row.description, text: row.text, fields: writtenFields(row.text),
                 uses: jsonOf<TaskUses>(row.uses), row };
    }

    /** Whether [person] may use [definition]: the permission it asks for, and every tool it needs. */
    private async mayUse(person: TaskPerson, definition: AITaskDefinition): Promise<boolean> {
        if (definition.sample === true && !config.AI.TASKS.SAMPLES.includes(definition.name)) return false;
        if (definition.permission !== undefined && !person.isAdmin
            && !(await getPermissionService().check(person.role, definition.permission, person.organizationId)).allowed) return false;
        if (definition.tools === undefined || definition.tools.length === 0) return true;
        const { policy } = await aiKnowledgeService().policy();
        const wanted = new Set(definition.tools);
        const tools = await appToolsFor(person.userId, person.organizationId,
            { accepts: tool => wanted.has(tool.name) && (policy.app.level === "approve" || tool.readOnly === true) });
        return tools.length === wanted.size;
    }

    /** A task of the SaaS in the language of [person], with the choices of its blanks. */
    private async definedTask(definition: AITaskDefinition, person: TaskPerson): Promise<FoundTask> {
        const key = `tasks.${definition.name}`;
        const textOf = (name: string, fallback: string) => (hasText("ai", `${key}.${name}`) ? translate(person.language, "ai", `${key}.${name}`) : fallback);
        const fields = await Promise.all(blanksOf(definition.text).map(async (name): Promise<FieldView> => {
            const field = definition.fields?.find(candidate => candidate.name === name) ?? { name, kind: "text" as const };
            const choices = field.kind !== "choice" ? null : typeof field.choices === "function" ? await field.choices(person) : field.choices ?? [];
            const placeholder = textOf(`fields.${name}.placeholder`, "");
            return { name, label: textOf(`fields.${name}`, name), kind: field.kind, max: field.max ?? DEFAULT_MAX[field.kind], choices,
                     placeholder: placeholder === "" ? null : placeholder };
        }));
        return { id: definition.name, origin: "app", title: textOf("title", definition.title), description: textOf("description", definition.description),
                 text: textOf("text", definition.text), fields, uses: definition.uses ?? null, row: null };
    }

    /** Why each kind cannot be on for [viewer] here: not available, or off by the company (null: it can). */
    private async closedKinds(viewer: AIViewer): Promise<ClosedKinds> {
        const [{ policy }, unavailable] = await Promise.all([aiKnowledgeService().policy(), aiKnowledgeService().unavailable(viewer.userId)]);
        return Object.fromEntries(AI_KNOWLEDGE_KINDS.map(kind => [kind, unavailable[kind] ?? (policy[kind].mode === "off" ? "off" : null)])) as ClosedKinds;
    }

    /** Why a task with [uses] cannot be used now: the app, the files or the web it counts on is not there (null: it can). */
    private problemOf(uses: TaskUses | null, closed: ClosedKinds, general = false): TaskUnavailable | null {
        // The general knowledge ([general]: of a task of the SaaS) is how the model writes: a task of a person goes on without it
        const missing = AI_KNOWLEDGE_KINDS.find(kind => (general || kind !== "general") && uses?.[kind] === true && closed[kind] !== null);
        return missing === undefined ? null : closed[missing];
    }

    /**
     * GET /ai/tasks: the tasks [viewer] may use here, in this order: mine, of the company, of the agency and of the SaaS; whether
     * they write the ones of the company, the roles those may be for and the limits.
     */
    async view(viewer: AIViewer, language: Language) {
        const person = this.personOf(viewer, language);
        const [written, canManage, isAgency, closed] = await Promise.all([this.rowsFor(viewer), this.mayManage(viewer), isAgencyRequest(), this.closedKinds(viewer)]);
        const order: TaskOrigin[] = ["mine", "company", "agency"];
        const found = written.map(({ row, origin }) => this.writtenTask(row, origin)).sort((a, b) => order.indexOf(a.origin) - order.indexOf(b.origin));
        const authors = await authorsOf(written.filter(item => item.origin === "company").map(item => item.row));
        const tasks = found.map(task => this.toResponse(task, this.problemOf(task.uses, closed),
            { canEdit: task.origin === "mine" || (task.origin === "company" && canManage), author: authors.get(task.row?.updated_by ?? "") ?? null }));
        for (const definition of registeredAITasks()) {
            // One of the SaaS that cannot be used is not shown: the person could do nothing about it
            if (this.problemOf(definition.uses ?? null, closed, true) !== null || !(await this.mayUse(person, definition))) continue;
            tasks.push(this.toResponse(await this.definedTask(definition, person), null, { canEdit: false, author: null }));
        }
        const caps = taskCaps();
        return {
            tasks,
            can_manage: canManage,
            can_share: canManage && isAgency,
            roles: canManage ? await rolesOfCompany(language) : [],
            limits: { title: TASK_LIMITS.title, description: TASK_LIMITS.description, text: TASK_LIMITS.text, blanks: TASK_LIMITS.blanks, mine: caps.person, company: caps.space },
        };
    }

    private toResponse(task: FoundTask, problem: TaskUnavailable | null, how: { canEdit: boolean; author: string | null }) {
        const ofCompany = task.origin === "company" && how.canEdit;
        return {
            id: task.id,
            origin: task.origin,
            title: task.title,
            description: task.description,
            text: task.text,
            fields: task.fields,
            uses: task.uses,
            // Who sees it (null: everybody), and whether the client workspaces use it: only for who writes it
            roles: ofCompany ? jsonOf<string[]>(task.row?.roles ?? null) : null,
            shared_with_clients: ofCompany ? Boolean(Number(task.row?.shared_with_clients ?? 0)) : null,
            can_edit: how.canEdit,
            unavailable_reason: problem,
            updated_by: how.author,
            updated_date: task.row?.updated_date ?? null,
        };
    }

    /** The stored task [id] that [viewer] may change (404 when they do not see it, 403 when they only use it). */
    private async editable(viewer: AIViewer, id: string): Promise<TaskRow> {
        const found = (await this.rowsFor(viewer)).find(item => String(item.row.id) === id);
        if (found === undefined) throw AIRequestError.notFound("Task");
        if (found.origin === "agency") throw AIRequestError.forbidden("A task of the agency is changed in the agency");
        if (found.origin === "company" && !(await this.mayManage(viewer))) {
            throw AIRequestError.forbidden(`Changing the tasks of the company needs the permission ${AI_TASKS_PERMISSION}`);
        }
        return found.row;
    }

    private async checkInput(viewer: AIViewer, input: TaskInput, language: Language): Promise<void> {
        if (input.scope !== "space") return;
        if (companyOfRequest() === null) throw AIRequestError.conflict("Without companies a task is of the SaaS (its code) or of each person");
        if (!(await this.mayManage(viewer))) throw AIRequestError.forbidden(`Writing the tasks of the company needs the permission ${AI_TASKS_PERMISSION}`);
        if (input.sharedWithClients !== null && !(await isAgencyRequest())) {
            throw AIRequestError.invalid("Only an agency shares its tasks with its client workspaces", "shared_with_clients", "invalid");
        }
        if (input.roles !== null) {
            const known = new Set((await rolesOfCompany(language)).map(role => role.code));
            const unknown = input.roles.find(code => !known.has(code));
            if (unknown !== undefined) throw AIRequestError.invalid(`The company has no role "${unknown}"`, "roles", "invalid");
        }
    }

    private async one(viewer: AIViewer, id: string, language: Language) {
        const task = (await this.view(viewer, language)).tasks.find(candidate => candidate.id === id);
        if (task === undefined) throw AIRequestError.notFound("Task");
        return task;
    }

    /** POST /ai/tasks: a task of mine, or of the company (ai.tasks). */
    async create(viewer: AIViewer, input: TaskInput, language: Language) {
        await this.checkInput(viewer, input, language);
        const space = spaceOfRequest();
        const owner = input.scope === "person" ? viewer.userId : null;
        const ds = await Database.getInstance();
        const [{ n }] = await ds.query("SELECT COUNT(*) AS n FROM ai_tasks WHERE space = ? AND scope = ? AND (? IS NULL OR user_id = ?)",
            [space, input.scope, owner, owner]);
        const max = taskCaps()[input.scope];
        if (Number(n) >= max) throw AIRequestError.conflict(`There are already ${max} tasks: delete one to add another`).with({ reason: "too_many_tasks", max });
        const result = await ds.query(
            "INSERT INTO ai_tasks (space, scope, user_id, title, description, text, uses, roles, shared_with_clients, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [space, input.scope, owner, input.title, input.description, input.text, input.uses === null ? null : JSON.stringify(input.uses),
             input.roles === null ? null : JSON.stringify(input.roles), input.sharedWithClients === true ? 1 : 0, viewer.userId]);
        return this.one(viewer, String(result.insertId), language);
    }

    /** PUT /ai/tasks/:id: the whole task again. Its scope does not change (one of mine is written again for the company). */
    async update(viewer: AIViewer, id: string, input: TaskInput, language: Language) {
        const row = await this.editable(viewer, id);
        if (row.scope !== input.scope) throw AIRequestError.invalid("The scope of a task does not change: write another one", "scope", "invalid");
        await this.checkInput(viewer, input, language);
        const shared = input.sharedWithClients ?? Boolean(Number(row.shared_with_clients));
        const ds = await Database.getInstance();
        await ds.query(
            "UPDATE ai_tasks SET title = ?, description = ?, text = ?, uses = ?, roles = ?, shared_with_clients = ?, updated_by = ?, updated_date = CURRENT_TIMESTAMP WHERE id = ?",
            [input.title, input.description, input.text, input.uses === null ? null : JSON.stringify(input.uses),
             input.roles === null ? null : JSON.stringify(input.roles), shared ? 1 : 0, viewer.userId, row.id]);
        return this.one(viewer, id, language);
    }

    /** DELETE /ai/tasks/:id. The conversations that used it keep its title. */
    async remove(viewer: AIViewer, id: string): Promise<{ id: string; scope: string; title: string }> {
        const row = await this.editable(viewer, id);
        const ds = await Database.getInstance();
        await ds.query("DELETE FROM ai_tasks WHERE id = ?", [row.id]);
        return { id, scope: row.scope, title: row.title };
    }

    /** The task [id] that [viewer] may use now, or 404. */
    private async usable(viewer: AIViewer, id: string, person: TaskPerson): Promise<FoundTask> {
        if (AI_TASK_NAME.test(id)) {
            const definition = aiTaskDefinition(id);
            if (definition === null || !(await this.mayUse(person, definition))) throw AIRequestError.notFound("Task");
            return this.definedTask(definition, person);
        }
        const found = (await this.rowsFor(viewer)).find(item => String(item.row.id) === id);
        if (found === undefined) throw AIRequestError.notFound("Task");
        return this.writtenTask(found.row, found.origin);
    }

    /** The value of each blank of [task] in [values]: all of them are needed (400 with the blank that is missing). */
    private valuesOf(task: FoundTask, values: Record<string, unknown>): Array<{ field: FieldView; value: string; shown: string }> {
        return task.fields.map(field => {
            const where = `task.values.${field.name}`;
            const raw = valueOfBlank(values, field.name);
            const value = typeof raw === "number" ? String(raw) : raw;
            if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
                throw AIRequestError.invalid(`"${field.name}" is required`, where, "required");
            }
            if (typeof value !== "string") throw AIRequestError.invalid(`"${field.name}" must be a text`, where, "invalid");
            const text = value.replace(/\r\n/g, "\n").trim();
            if (text.length > field.max) throw AIRequestError.invalid(`"${field.name}" must have at most ${field.max} characters`, where, "too_long", { max: field.max });
            if (field.kind === "email" && !EMAIL.test(text)) throw AIRequestError.invalid(`"${field.name}" must be an email`, where, "invalid");
            if (field.kind !== "choice") return { field, value: text, shown: text };
            const choice = field.choices?.find(candidate => candidate.value === text);
            if (choice === undefined) throw AIRequestError.invalid(`"${field.name}" must be one of its options`, where, "invalid");
            return { field, value: choice.value, shown: choice.label };
        });
    }

    /**
     * POST /ai/chat { task }: the question of the task [request] for [viewer], what it uses (a kind the company locked follows
     * the lock) and what the conversation keeps of it. [asked] is what the person has on in the chat, for what the task does not say.
     */
    async prepare(viewer: AIViewer, request: TaskRequest, asked: KnowledgeRequest, language: Language): Promise<PreparedTask> {
        const task = await this.usable(viewer, request.id, this.personOf(viewer, language));
        const problem = this.problemOf(task.uses, await this.closedKinds(viewer), task.origin === "app");
        if (problem !== null) throw AIRequestError.conflict("The task needs something that is not available here now").with({ reason: "task_unavailable", why: problem });
        const values = this.valuesOf(task, request.values);
        const message = fillBlanks(task.text, Object.fromEntries(values.map(item => [item.field.name, item.value])));
        const max = config.AI.LIMITS.MAX_INPUT_CHARS;
        if (message.length > max) throw AIRequestError.invalid(`The task with its values has more than ${max} characters`, "task", "too_long", { max });
        return {
            message,
            ownText: task.origin !== "mine" && values.length === 0,
            use: task.uses === null ? asked : await aiKnowledgeService().withinLocks(viewer, { ...asked, ...task.uses }),
            used: {
                id: task.id, title: task.title,
                values: values.map(({ field, shown }) => ({ label: field.label, value: shown.length > SHOWN_VALUE_CHARS ? `${shown.slice(0, SHOWN_VALUE_CHARS)}…` : shown })),
            },
        };
    }
}

let instance: AITaskService | null = null;

export function aiTaskService(): AITaskService {
    instance ??= new AITaskService();
    return instance;
}
