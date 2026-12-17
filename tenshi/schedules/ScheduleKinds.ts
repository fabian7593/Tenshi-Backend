import { Language } from "tenshi/i18n/Languages";

/*
    3.1.26: what can be scheduled. Each module registers its kinds in its onLoad: the module ai the kind "task" (a task of the AI),
    the module reports the kind "dashboard". A SaaS adds its own the same way:

        registerScheduleKind({
            kind: "stock-count",
            spends: false,
            files: [],
            isOn: () => true,
            check: async (person, targetId) => ({ targetId, title: "Stock count", options: {} }),
            run: async (person, work) => ({ status: "done", link: "/stock" }),
        });

    Nobody is watching when it runs: a kind does only what the person could do by hand at that moment (their permissions are
    read again each time), and what changes something waits for their approval.
*/

/** For whom it runs: as a request of theirs would see them now. */
export interface SchedulePerson {
    userId: string;
    /** The effective role, in the company of the schedule */
    role: string | null;
    isAdmin: boolean;
    organizationId: string | null;
    language: Language;
}

/** What the person chose, once checked: what it is about, its title and the options of the kind (JSON). */
export interface ScheduleTarget {
    targetId: string;
    title: string;
    options: Record<string, unknown>;
}

/** One time of a schedule. */
export interface ScheduleWork {
    /** The id of this time (36 characters) */
    runId: string;
    targetId: string;
    options: Record<string, unknown>;
    /** The most credits this time may use (null: none set). Every credit charged inside run() counts (tenshi/credits/CreditScope.ts) */
    maxCredits: number | null;
    /** Whether the person is told by email too: only then a file is of use */
    email: boolean;
}

export interface ScheduleFile {
    filename: string;
    content: Buffer;
}

/**
 * How one time ended: its result is in [link], a page of the front end. "waiting": it wants to change something and waits there
 * for the approval of the person; [ref] is what waits, and the kind says later how it ended (settled).
 */
export interface ScheduleOutcome {
    status: "done" | "waiting";
    link: string;
    ref?: string;
    /** The title of what it ran, when it changed */
    title?: string;
    /** It goes with the email */
    file?: ScheduleFile | null;
}

/**
 * Why one time did not end well:
 *   cap            it would pass the credits the person gave it
 *   no_credits     the credits of the month ended
 *   rules          the rules of the AI of the company stopped the question
 *   no_sources     the files have nothing about it
 *   not_available  what it runs is not there any more, or this person may not use it now
 *   values         the task asks for other values now
 *   no_access      the person may not schedule here any more
 *   open           the time before still waits for an approval, or did not end
 *   late           the server was stopped at that hour, and it is too late now
 *   failed         something else went wrong
 */
export const SCHEDULE_REASONS = ["cap", "no_credits", "rules", "no_sources", "not_available", "values", "no_access", "open", "late", "failed"] as const;
export type ScheduleReason = typeof SCHEDULE_REASONS[number];

/**
 * This time cannot go on, and trying it again would not help. A kind may also let the errors of its module go: a RequestError
 * (400, 404...) and the refusals of the credits are told apart by the worker; anything else is tried again by the queue.
 */
export class ScheduleStop extends Error {
    constructor(readonly reason: ScheduleReason) {
        super(`The schedule stopped: ${reason}`);
        this.name = "ScheduleStop";
    }
}

export interface ScheduleKind {
    /** "task", "dashboard": lowercase letters, digits and "-" */
    kind: string;
    /** Whether it uses credits of the AI: the person sets the most one time may use */
    spends: boolean;
    /** The files that may go with the email ("pdf", "xlsx"...) */
    files: readonly string[];
    /** Whether it can be used now (its module, its piece of the AI) */
    isOn(): boolean | Promise<boolean>;
    /** What [person] chose, checked: throws the error of its module (404, 400) when it cannot be */
    check(person: SchedulePerson, targetId: string, options: Record<string, unknown>): Promise<ScheduleTarget>;
    run(person: SchedulePerson, work: ScheduleWork): Promise<ScheduleOutcome>;
    /** How what waited in [ref] ended, or null while it still waits. A change the person refused is "done": they decided */
    settled?(ref: string): Promise<"done" | "failed" | null>;
}

const KIND_NAME = /^[a-z][a-z0-9-]{0,29}$/;
const kinds = new Map<string, ScheduleKind>();

export function registerScheduleKind(kind: ScheduleKind): void {
    if (!KIND_NAME.test(kind.kind)) throw new Error(`"${kind.kind}" is not a valid name for a kind of schedule`);
    kinds.set(kind.kind, kind);
}

export function scheduleKind(name: string): ScheduleKind | null {
    return kinds.get(name) ?? null;
}

/** The kinds that can be used now. */
export async function scheduleKindsOn(): Promise<ScheduleKind[]> {
    const on: ScheduleKind[] = [];
    for (const kind of kinds.values()) if (await kind.isOn()) on.push(kind);
    return on;
}
