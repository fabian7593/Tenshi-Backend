/*
    3.1.22: the rules of a company in the runs of agents (d27: the agents inherit them). The module ai
    sets these hooks when it loads (its rules live there); the worker of a run uses them, inside the
    organization of the run:

        checkInput     3.1.25: the check of the topic of what the run was asked, before its first step (a
                       model answers it, so it is here and never makes the person wait). Out of bounds:
                       the message for it, recorded for the owner, and the run ends there
        systemSuffix   the block of the rules, added at the end of the system prompt of each agent
        checkOutput    the final output after the check of the words and the competitors (an output that
                       breaks them becomes the message for out of bounds, recorded for the owner)

    Without the module (a script, a test) a run has no rules of a company.
*/

export interface RunRulesHooks {
    /** The message for out of bounds, or null: the run goes on. */
    checkInput(userId: string, text: string): Promise<string | null>;
    systemSuffix(userId: string): Promise<string>;
    checkOutput(userId: string, text: string): Promise<string>;
}

let hooks: RunRulesHooks | null = null;

/** Sets (or removes, with null) the rules of the runs. */
export function setRunRules(next: RunRulesHooks | null): void {
    hooks = next;
}

/** The rules of the runs, or null. */
export function runRules(): RunRulesHooks | null {
    return hooks;
}
