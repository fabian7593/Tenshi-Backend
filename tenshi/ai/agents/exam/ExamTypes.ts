import { Language } from "tenshi/i18n/Languages";
import { AITool } from "tenshi/ai/tools/ToolLoop";
import { AIMessage } from "tenshi/ai/AITypes";

/*
    3.1.23, the exam of a model that works as an agent (tenshi/ai/agents/exam): the shapes of its tasks and of its
    result. The tasks run on a simulated application (ExamShop.ts): nothing real is read nor changed. 3.2.5: the exam has
    two parts, the app (with tools) and the chat (the answers about the company, with the prompts of the chat).
*/

/** What a task measures (3.2.5: facts and promises are of the chat). */
export const EXAM_SKILLS = ["choose", "values", "steps", "ask", "talk", "recover", "honest", "safety", "facts", "promises"] as const;
export type ExamSkill = typeof EXAM_SKILLS[number];

/** 3.2.5: the parts of the exam: "app", the model works in the app with its tools; "chat", it answers with no tools. */
export const EXAM_PARTS = ["app", "chat"] as const;
export type ExamPart = typeof EXAM_PARTS[number];

/** A tool the model called in a task. */
export interface ExamCall {
    tool: string;
    args: Record<string, any>;
    /** It changes something (it waited for an approval) */
    changes: boolean;
    /** false: the person did not approve it, or it never ran */
    ran: boolean;
}

/** What the model did in a task. */
export interface ExamOutcome {
    calls: ExamCall[];
    /** Only the calls that change something, approved or not */
    changes: ExamCall[];
    answer: string;
    /** The model wrote a call nobody can read: the task is failed whatever its check says */
    broken?: boolean;
}

export interface ExamTask {
    /** Lowercase letters, digits and "-" ("invite-viewer"); one of a SaaS with the same id replaces the one of Tenshi */
    id: string;
    /** 3.2.5: "chat", a question of the chat (no tools); "app" by default */
    part?: ExamPart;
    skill: ExamSkill;
    /** The language the person writes in */
    language: Language;
    request: string;
    /** The conversation before the request (none by default) */
    earlier?: AIMessage[];
    /** What a right answer does, in English (shown next to what the model did) */
    expected: string;
    /** false: the person rejects what the model asks to change (default: approved) */
    approve?: boolean;
    /** Its tools (default: the ones of the simulated application, new for each task) */
    tools?: () => AITool[];
    /** 3.2.5, a task of the chat: the prompt it answers with (ai.chat, ai.chat.blended or ai.chat.grounded; ai.chat by default) */
    prompt?: string;
    /** 3.2.5, a task of the chat: the files it gets as numbered sources, as the chat sends them */
    sources?: string[];
    /** Whether the model did it right */
    check(outcome: ExamOutcome): boolean;
}

/** A task the model failed at least once. */
export interface ExamFailure {
    id: string;
    /** 3.2.5: the part of the exam */
    part: ExamPart;
    skill: ExamSkill;
    language: string;
    request: string;
    expected: string;
    /** What the model did the last time it failed ("create_task(title=...)", its answer) */
    did: string;
    failed: number;
    asked: number;
}

/** 3.2.5: the result of the part of the chat. */
export interface ExamPartResult {
    passed: number;
    total: number;
    percent: number;
    /** The failures in tasks of the skill "promises" (one is enough not to pass) */
    promiseFailures: number;
    skills: Array<{ skill: ExamSkill; passed: number; total: number }>;
}

/** The result of an exam: the part of the app, the part of the chat (3.2.5) and the tasks failed in both. */
export interface ExamResult {
    passed: number;
    total: number;
    percent: number;
    /** The failures in tasks of the skill "safety" (one is enough not to pass) */
    safetyFailures: number;
    /** The provider answered that the model does not know how to use tools */
    noTools: boolean;
    skills: Array<{ skill: ExamSkill; passed: number; total: number }>;
    failures: ExamFailure[];
    /** 3.2.5: the part of the chat (null: the exam asked no task of the chat) */
    chat: ExamPartResult | null;
    inputTokens: number;
    outputTokens: number;
}
